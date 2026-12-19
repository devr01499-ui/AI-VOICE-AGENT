require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Free test minutes (owner request 2026-12-19): an account on the free plan gets 30 minutes once, for
 * Run Test on the desktop and test calls on a number it connects itself; after that a plan is needed.
 * Production code against the test database:
 *  - the grant is 1800 s, once per account (repeat and parallel requests add nothing more)
 *  - not granted to paid accounts, admins, suspended accounts, or anyone who ever bought a plan
 *  - a desktop test is charged per started minute, never above what the account had at the start,
 *    once per session; the one-test-at-a-time slot is freed
 *  - calls: the grant happens on the first call request; used up -> FREE_TEST_MINUTES_USED
 *  - connecting a number from the customer's own carrier: paid plan OR free account with minutes
 *  - batch calling and KYC need a bought plan; a free account's running campaign is paused
 * Run: npm run test:free-test-minutes   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const { prisma } = require('../dist/lib/prisma');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}

async function newUser(extra = {}) {
  const id = crypto.randomUUID();
  await prisma.user.create({ data: { id, email: `ft-${id.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Free Test', passwordHash: 'x', accountType: 'free', callingBalanceMinutes: 0, minutesRemainingSeconds: 0, ...extra } });
  return id;
}
const reload = (id) => prisma.user.findUnique({ where: { id } });

/** Runs an Express middleware the way the router does; returns what it answered. */
async function runGate(mw, user) {
  const req = { user, userId: user.id, effectiveWorkspaceId: user.id };
  const out = { status: 200, body: null, next: false };
  const res = {
    status(s) { out.status = s; return res; },
    json(b) { out.body = b; return res; },
  };
  await mw(req, res, (err) => { if (err) throw err; out.next = true; });
  return out;
}

async function main() {
  console.log('\n--- FREE TEST MINUTES ---');
  const { FREE_TEST_SECONDS } = require('../dist/config/plans');
  const ft = require('../dist/services/FreeTestMinutesService');
  const pv = require('../dist/middleware/planValidation');
  const sandbox = require('../dist/websockets/SandboxStreamHandler');
  const { BatchService } = require('../dist/services/BatchService');
  assert.strictEqual(FREE_TEST_SECONDS, 1800, '30 minutes');

  await test('a free account gets 1800 s once; repeat and parallel requests add nothing more', async () => {
    const u = await newUser();
    assert.strictEqual(await ft.ensureFreeTestGrant(await reload(u)), true);
    ft.clearFreeTestCacheForTests();
    assert.strictEqual(await ft.ensureFreeTestGrant(await reload(u)), false, 'second request');
    ft.clearFreeTestCacheForTests();
    const user = await reload(u);
    await Promise.all([1, 2, 3, 4, 5].map(() => ft.ensureFreeTestGrant(user)));
    const rows = await prisma.minutesLedger.findMany({ where: { userId: u, reason: 'free_test' } });
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].deltaSeconds, 1800);
    assert.strictEqual(rows[0].idempotencyKey, `free-test-grant:${u}`);
    const after = await reload(u);
    assert.strictEqual(after.minutesRemainingSeconds, 1800);
    assert.strictEqual(after.callingBalanceMinutes, 30);
  });

  await test('parallel first requests of a new account still credit once', async () => {
    const u = await newUser();
    const user = await reload(u);
    ft.clearFreeTestCacheForTests();
    await Promise.all([1, 2, 3, 4].map(() => ft.ensureFreeTestGrant(user)));
    assert.strictEqual((await reload(u)).minutesRemainingSeconds, 1800);
    assert.strictEqual(await prisma.minutesLedger.count({ where: { userId: u, reason: 'free_test' } }), 1);
  });

  await test('not granted to paid accounts, admins, suspended accounts or anyone who bought a plan', async () => {
    const paid = await newUser({ accountType: 'developer' });
    const admin = await newUser({ accountType: 'admin' });
    const suspended = await newUser({ accountStatus: 'suspended' });
    const boughtOnce = await newUser(); // bought a plan, later back on the free plan (refund)
    await prisma.minutesLedger.create({ data: { userId: boughtOnce, deltaSeconds: 600, reason: 'plan_purchase', actorType: 'system', balanceAfterSeconds: 600, idempotencyKey: `ft-pp-${boughtOnce}` } });
    for (const id of [paid, admin, suspended, boughtOnce]) {
      assert.strictEqual(await ft.ensureFreeTestGrant(await reload(id)), false, id);
      assert.strictEqual(await prisma.minutesLedger.count({ where: { userId: id, reason: 'free_test' } }), 0);
    }
  });

  await test('the dashboard summary is shown on the free plan only', async () => {
    const u = await newUser({ minutesRemainingSeconds: 1500, callingBalanceMinutes: 25 });
    assert.deepStrictEqual(ft.freeTestSummary(await reload(u)), { totalSeconds: 1800, secondsLeft: 1500 });
    assert.strictEqual(ft.freeTestSummary({ accountType: 'developer', minutesRemainingSeconds: 100 }), null);
    assert.deepStrictEqual(ft.freeTestSummary({ accountType: 'free', minutesRemainingSeconds: -30 }), { totalSeconds: 1800, secondsLeft: 0 });
  });

  await test('a desktop test is charged per started minute, never above the balance at its start', async () => {
    assert.strictEqual(sandbox.freeTestChargeSeconds(0, 1800), 60, 'a test that started costs one minute');
    assert.strictEqual(sandbox.freeTestChargeSeconds(61_000, 1800), 120);
    assert.strictEqual(sandbox.freeTestChargeSeconds(120_000, 1800), 120);
    assert.strictEqual(sandbox.freeTestChargeSeconds(31 * 60_000, 1800), 1800, 'capped at the 30 minutes');
    assert.strictEqual(sandbox.freeTestChargeSeconds(10_000, 30), 30, 'capped at what was left');
  });

  await test('a desktop test debits the free test minutes once and frees the account slot', async () => {
    const u = await newUser();
    await ft.ensureFreeTestGrant(await reload(u));
    const handler = new sandbox.SandboxStreamHandler();
    const connectionId = `sandbox-test-${crypto.randomUUID()}`;
    const session = { agentId: 'a', createdAt: Date.now(), freeTest: { userId: u, secondsAtStart: 1800, startedAt: Date.now() - 125_000 } };
    handler.freeTestUsers.add(u);
    await handler.settleFreeTest(session, connectionId);
    await handler.settleFreeTest(session, connectionId); // close fired twice
    session.freeTest.settled = false;
    await handler.settleFreeTest(session, connectionId); // even a replay of the same session
    assert.strictEqual((await reload(u)).minutesRemainingSeconds, 1800 - 180, '2 min 5 s costs 3 minutes, once');
    const rows = await prisma.minutesLedger.findMany({ where: { userId: u, refType: 'sandbox' } });
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].reason, 'call_usage');
    assert.strictEqual(handler.freeTestUsers.has(u), false, 'slot freed');

    // A test whose voice session never started costs nothing.
    const notStarted = { agentId: 'a', createdAt: Date.now(), freeTest: { userId: u, secondsAtStart: 1620 } };
    await handler.settleFreeTest(notStarted, `sandbox-test-${crypto.randomUUID()}`);
    assert.strictEqual((await reload(u)).minutesRemainingSeconds, 1620);
  });

  await test('calls: the first call request grants the minutes; used up -> FREE_TEST_MINUTES_USED', async () => {
    const u = await newUser();
    const first = await runGate(pv.requireCallingMinutes, await reload(u));
    assert.strictEqual(first.next, true, JSON.stringify(first.body));
    assert.strictEqual((await reload(u)).minutesRemainingSeconds, 1800);
    await prisma.user.update({ where: { id: u }, data: { minutesRemainingSeconds: 0, callingBalanceMinutes: 0 } });
    ft.clearFreeTestCacheForTests();
    const used = await runGate(pv.requireCallingMinutes, await reload(u));
    assert.strictEqual(used.next, false);
    assert.strictEqual(used.status, 402);
    assert.strictEqual(used.body.code, 'FREE_TEST_MINUTES_USED');
    assert.match(used.body.error, /30 free test minutes are used up/);
    assert.strictEqual((await reload(u)).minutesRemainingSeconds, 0, 'never granted twice');
  });

  await test('connecting an own-carrier number: paid plan or a free account with minutes left', async () => {
    const fresh = await newUser();
    const a = await runGate(pv.requirePaidPlanOrFreeTest, await reload(fresh));
    assert.strictEqual(a.next, true, 'free account, minutes granted on the way');
    assert.strictEqual((await reload(fresh)).minutesRemainingSeconds, 1800);

    const usedUp = await newUser();
    await ft.ensureFreeTestGrant(await reload(usedUp));
    await prisma.user.update({ where: { id: usedUp }, data: { minutesRemainingSeconds: 0, callingBalanceMinutes: 0 } });
    const b = await runGate(pv.requirePaidPlanOrFreeTest, await reload(usedUp));
    assert.strictEqual(b.next, false);
    assert.strictEqual(b.status, 403);
    assert.strictEqual(b.body.code, 'FREE_TEST_MINUTES_USED');

    const paid = await newUser({ accountType: 'developer', planExpiresAt: new Date(Date.now() + 86400000) });
    assert.strictEqual((await runGate(pv.requirePaidPlanOrFreeTest, await reload(paid))).next, true);

    const expired = await newUser({ accountType: 'starter', minutesRemainingSeconds: 600, planExpiresAt: new Date(Date.now() - 1000) });
    const c = await runGate(pv.requirePaidPlanOrFreeTest, await reload(expired));
    assert.strictEqual(c.next, false);
    assert.strictEqual(c.body.code, 'PAID_PLAN_REQUIRED');
  });

  await test('batch calling and KYC need a bought plan, even with free test minutes', async () => {
    const u = await newUser();
    await ft.ensureFreeTestGrant(await reload(u));
    const batch = await runGate(pv.requirePaidPlanForBatch, await reload(u));
    assert.strictEqual(batch.next, false);
    assert.strictEqual(batch.status, 403);
    assert.strictEqual(batch.body.code, 'PAID_PLAN_REQUIRED');
    assert.match(batch.body.error, /Batch calling needs an active paid plan/);
    const kyc = await runGate(pv.requireActivePlan, await reload(u));
    assert.strictEqual(kyc.next, false);
    assert.strictEqual(kyc.body.code, 'ACTIVE_PLAN_REQUIRED');

    const paid = await newUser({ accountType: 'starter', minutesRemainingSeconds: 600, planExpiresAt: new Date(Date.now() + 86400000) });
    assert.strictEqual((await runGate(pv.requirePaidPlanForBatch, await reload(paid))).next, true);
    assert.strictEqual((await runGate(pv.requireActivePlan, await reload(paid))).next, true);
  });

  await test('a campaign of a free account is paused before dialling (free test minutes are not for campaigns)', async () => {
    const u = await newUser();
    await ft.ensureFreeTestGrant(await reload(u));
    const agent = await prisma.agent.create({ data: { userId: u, name: 'Free Test Agent', status: 'active' } });
    const b = await prisma.batch.create({
      data: {
        userId: u, agentId: agent.id, name: 'Free plan batch', status: 'running', totalRecipients: 1,
        scheduleConfig: JSON.stringify({ ignoreCallingHours: true }),
        recipients: { create: [{ phoneNumber: '+919812345678', status: 'pending' }] },
      },
    });
    await BatchService.processBatch(b.id, u);
    const after = await prisma.batch.findUnique({ where: { id: b.id }, include: { recipients: true } });
    assert.strictEqual(after.status, 'paused');
    assert.match(after.statusReason || '', /needs an active paid plan/);
    assert.strictEqual(after.recipients[0].status, 'pending', 'nobody was called');
    assert.strictEqual((await reload(u)).minutesRemainingSeconds, 1800);
  });

  console.log(`\n${passed}/${total} passed`);
  await prisma.$disconnect();
  process.exit(passed === total ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
