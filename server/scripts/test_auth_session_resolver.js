require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * requireAuth session resolver (owner reports 2026-11-22/23: "We could not open <agent>. We could
 * not verify your session ... AUTH-TRACE-..." on the free database plan).
 *
 * The old middleware, for EVERY request: verified the token with Supabase, read the user row,
 * looked the email up again, and wrote the user row (upsert); a page load fires ~10 such requests
 * in parallel with the same token, all writing the same row. Any failure in that write blocked an
 * existing, valid customer.
 *
 * Production code path: the real requireAuth on an express app; only the Supabase token check is
 * stubbed; Prisma calls are counted (and in one case made to fail) on the real test database.
 */
const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const { prisma } = require('../dist/lib/prisma');

let passed = 0;
let total = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}

function get(port, path, token, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...extraHeaders } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(body); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  console.log('\n--- requireAuth: session resolver ---');
  const { supabaseClient } = require('../dist/utils/supabase');
  const { requireAuth } = require('../dist/middleware/auth');

  // token -> Supabase user. Tokens are the user ids here.
  const users = new Map();
  let getUserCalls = 0;
  supabaseClient.auth.getUser = async (token) => {
    getUserCalls++;
    await new Promise((r) => setTimeout(r, 40)); // a real network round trip, so requests overlap
    const u = users.get(token);
    if (!u) return { data: { user: null }, error: Object.assign(new Error('invalid JWT'), { name: 'AuthApiError', status: 403 }) };
    return { data: { user: u }, error: null };
  };
  const now = new Date().toISOString();
  const makeUser = (name) => {
    const id = crypto.randomUUID();
    const email = `resolver-${id.slice(0, 8)}@claritiy-test.co.in`;
    users.set(id, { id, email, email_confirmed_at: now, user_metadata: { full_name: name } });
    return { id, email };
  };

  // Count user-row writes made by requireAuth.
  const writes = { upsert: 0, update: 0 };
  const realUpsert = prisma.user.upsert.bind(prisma.user);
  const realUpdate = prisma.user.update.bind(prisma.user);
  let failProfileSync = false;
  prisma.user.upsert = async (...args) => { writes.upsert++; return realUpsert(...args); };
  prisma.user.update = async (...args) => {
    const data = args[0] && args[0].data;
    const isLastSeen = data && Object.keys(data).length === 1 && 'lastSeenAt' in data;
    if (!isLastSeen) {
      writes.update++;
      if (failProfileSync) throw new Error('simulated: could not write the profile row');
    }
    return realUpdate(...args);
  };

  const { requireActivePlan, requireCallingMinutes } = require('../dist/middleware/planValidation');
  const app = express();
  app.get('/whoami', requireAuth, (req, res) => res.json({ success: true, data: { userId: req.userId, fullName: req.user.fullName } }));
  app.get('/plan-gated', requireAuth, requireActivePlan, (req, res) => res.json({ success: true }));
  app.get('/call-gated', requireAuth, requireCallingMinutes, (req, res) => res.json({ success: true }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const port = server.address().port;
  const created = [];

  try {
    const alice = makeUser('Alice Rao');
    created.push(alice.id);

    await test('a brand-new account: 10 parallel first requests -> all 200, one user row', async () => {
      const results = await Promise.all(Array.from({ length: 10 }, () => get(port, '/whoami', alice.id)));
      results.forEach((r) => assert.strictEqual(r.status, 200, JSON.stringify(r.json)));
      const rows = await prisma.user.count({ where: { id: alice.id } });
      assert.strictEqual(rows, 1);
    });

    await test('a brand-new account signing in from 8 tabs (8 tokens) at once -> all 200, one row', async () => {
      const dana = makeUser('Dana');
      created.push(dana.id);
      const tabs = Array.from({ length: 8 }, (_, i) => `${dana.id}-tab${i}`);
      tabs.forEach((t) => users.set(t, users.get(dana.id)));
      const results = await Promise.all(tabs.flatMap((t) => [get(port, '/whoami', t), get(port, '/whoami', t)]));
      results.forEach((r) => assert.strictEqual(r.status, 200, JSON.stringify(r.json)));
      assert.strictEqual(await prisma.user.count({ where: { id: dana.id } }), 1);
    });

    await test('10 parallel requests with the same token share ONE Supabase check', async () => {
      getUserCalls = 0;
      const results = await Promise.all(Array.from({ length: 10 }, () => get(port, '/whoami', alice.id)));
      results.forEach((r) => assert.strictEqual(r.status, 200));
      assert.strictEqual(getUserCalls, 1, `Supabase checks: ${getUserCalls}`);
    });

    await test('an existing account with nothing changed: NO user-row write per request', async () => {
      writes.upsert = 0; writes.update = 0;
      for (let i = 0; i < 3; i++) assert.strictEqual((await get(port, '/whoami', alice.id)).status, 200);
      assert.deepStrictEqual(writes, { upsert: 0, update: 0 });
    });

    await test('a changed name is still synced (same end state as before), once', async () => {
      users.get(alice.id).user_metadata.full_name = 'Alice R. Rao';
      writes.update = 0;
      const r = await get(port, '/whoami', alice.id);
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.data.fullName, 'Alice R. Rao');
      assert.strictEqual(writes.update, 1);
      const row = await prisma.user.findUnique({ where: { id: alice.id } });
      assert.strictEqual(row.fullName, 'Alice R. Rao');
    });

    await test('a failed profile write never locks an existing customer out (200, stored profile)', async () => {
      users.get(alice.id).user_metadata.full_name = 'Alice New Name';
      failProfileSync = true;
      const r = await get(port, '/whoami', alice.id);
      failProfileSync = false;
      assert.strictEqual(r.status, 200, JSON.stringify(r.json));
      assert.strictEqual(r.json.data.fullName, 'Alice R. Rao');
    });

    await test('signed-out / invalid token is still 401, and nothing is served from memory afterwards', async () => {
      const r = await get(port, '/whoami', 'not-a-real-user');
      assert.strictEqual(r.status, 401);
      users.delete(alice.id); // the session is revoked at Supabase
      const after = await get(port, '/whoami', alice.id);
      assert.strictEqual(after.status, 401, 'a revoked session must not be accepted from a cache');
    });

    await test('a suspended account is still refused (403)', async () => {
      const bob = makeUser('Bob');
      created.push(bob.id);
      assert.strictEqual((await get(port, '/whoami', bob.id)).status, 200);
      await prisma.user.update({ where: { id: bob.id }, data: { accountStatus: 'suspended' } });
      const r = await get(port, '/whoami', bob.id);
      assert.strictEqual(r.status, 403);
      assert.strictEqual(r.json.error, 'ACCOUNT_SUSPENDED');
    });

    // Resale sweep 2026-12-03: a reseller adds the people it sells to as team members.
    const team = async (ownerData) => {
      const owner = makeUser('Reseller Owner');
      const member = makeUser('Bought Seat');
      created.push(owner.id, member.id);
      assert.strictEqual((await get(port, '/whoami', owner.id)).status, 200);
      assert.strictEqual((await get(port, '/whoami', member.id)).status, 200);
      await prisma.user.update({ where: { id: owner.id }, data: ownerData });
      await prisma.teamMember.create({ data: { ownerId: owner.id, memberId: member.id, role: 'admin' } });
      return { owner, member };
    };
    const PAID = { accountType: 'developer', minutesRemainingSeconds: 6000 };

    await test('team members of a SUSPENDED workspace are refused (403 WORKSPACE_SUSPENDED); active workspace still 200', async () => {
      const { owner, member } = await team(PAID);
      assert.strictEqual((await get(port, '/whoami', member.id)).status, 200, 'member of an active workspace');
      await prisma.user.update({ where: { id: owner.id }, data: { accountStatus: 'suspended' } });
      const r = await get(port, '/whoami', member.id);
      assert.strictEqual(r.status, 403, 'the member kept using the suspended workspace before the fix');
      assert.strictEqual(r.json.error, 'WORKSPACE_SUSPENDED');
      await prisma.teamMember.deleteMany({ where: { ownerId: owner.id } });
    });

    await test('plan and calling gates judge the WORKSPACE OWNER, not the member', async () => {
      const { owner, member } = await team(PAID);
      assert.strictEqual((await get(port, '/plan-gated', member.id)).status, 200, 'member of a paying workspace may use plan features');
      assert.strictEqual((await get(port, '/call-gated', member.id)).status, 200, 'member of a workspace with minutes may call');
      await prisma.user.update({ where: { id: owner.id }, data: { accountStatus: 'restricted' } });
      const restricted = await get(port, '/call-gated', member.id);
      assert.strictEqual(restricted.status, 403, 'a restricted workspace cannot call through its members');
      assert.strictEqual(restricted.json.code, 'ACCOUNT_RESTRICTED');
      // A member who bought a plan on their own account cannot lend it to an unpaid workspace.
      await prisma.user.update({ where: { id: owner.id }, data: { accountStatus: 'active', accountType: 'free', minutesRemainingSeconds: 0 } });
      // The owner was a paying workspace, so its ledger holds a purchase: no free test minutes
      // (FreeTestMinutesService grants them only to accounts that never bought a plan).
      await prisma.minutesLedger.create({ data: { userId: owner.id, deltaSeconds: 600, reason: 'plan_purchase', actorType: 'system', balanceAfterSeconds: 600, idempotencyKey: `asr-pp-${owner.id}` } });
      await prisma.user.update({ where: { id: member.id }, data: { accountType: 'enterprise', minutesRemainingSeconds: 6000 } });
      const unpaid = await get(port, '/plan-gated', member.id);
      assert.strictEqual(unpaid.status, 403, 'the workspace has no plan');
      assert.strictEqual(unpaid.json.code, 'ACTIVE_PLAN_REQUIRED');
      assert.strictEqual((await get(port, '/call-gated', member.id)).status, 402, 'the workspace has no minutes');
      assert.strictEqual((await get(port, '/plan-gated', owner.id)).status, 403, 'the owner is judged on their own account, as before');
      await prisma.teamMember.deleteMany({ where: { ownerId: owner.id } });
    });

    await test('one login used from 5 networks within 30 min is flagged high-risk for staff (never blocked)', async () => {
      const { networkOf, SharedLoginMonitor } = require('../dist/services/SharedLoginMonitor');
      assert.strictEqual(networkOf('203.0.113.7'), '203.0.113');
      assert.strictEqual(networkOf('::ffff:198.51.100.9'), '198.51.100');
      assert.strictEqual(networkOf('2401:4900:1c2a:5::1'), '2401:4900:1c2a::/48');
      assert.strictEqual(networkOf('127.0.0.1'), null);
      // Unit: window, threshold, cooldown, same network counted once.
      const flags = [];
      const m = new SharedLoginMonitor({ windowMs: 1000, threshold: 3, cooldownMs: 5000, maxTrackedUsers: 2 }, async (u, n) => { flags.push([u, n]); });
      const t0 = 1_000_000;
      assert.strictEqual(m.record('u1', '10.1.1.1', t0), false);
      assert.strictEqual(m.record('u1', '10.1.1.200', t0 + 1), false, 'same /24 = same network');
      assert.strictEqual(m.record('u1', '10.2.2.2', t0 + 2), false);
      assert.strictEqual(m.record('u1', '10.3.3.3', t0 + 3), true, 'third network in the window');
      assert.strictEqual(m.record('u1', '10.4.4.4', t0 + 4), false, 'flagged once per cooldown');
      assert.strictEqual(m.record('u2', '10.1.1.1', t0), false);
      assert.strictEqual(m.record('u2', '10.2.2.2', t0 + 2000), false);
      assert.strictEqual(m.record('u2', '10.3.3.3', t0 + 4000), false, 'networks older than the window do not count');
      m.record('u3', '10.9.9.9', t0);
      assert.ok(m.trackedUsers() <= 2, 'memory is bounded');
      await new Promise((r) => setImmediate(r));
      assert.deepStrictEqual(flags, [['u1', 3]]);

      // Production path: real requireAuth, real monitor, real staff flag in the database.
      const seller = makeUser('Shared Login');
      created.push(seller.id);
      for (let i = 1; i <= 5; i++) {
        const r = await get(port, '/whoami', seller.id, { 'x-forwarded-for': `198.51.${100 + i}.10` });
        assert.strictEqual(r.status, 200, 'the request itself is never blocked');
      }
      let profile = null;
      for (let i = 0; i < 20 && !profile; i++) {
        await new Promise((r) => setTimeout(r, 50));
        profile = await prisma.customerAdminProfile.findUnique({ where: { userId: seller.id } });
      }
      assert.ok(profile, 'the account was flagged for staff');
      assert.strictEqual(profile.riskLevel, 'high', 'shows in Admin → Overview "Needs Attention"');
      assert.ok(profile.tags.includes('shared-login') && /5 different internet connections/.test(profile.riskNote));
      assert.ok(!/198\.51/.test(profile.riskNote), 'no addresses are stored');

      // Staff decisions win: an account marked shared-login-ok is never re-flagged.
      const { flagSharedLogin } = require('../dist/services/SharedLoginMonitor');
      const fine = makeUser('Fine');
      created.push(fine.id);
      assert.strictEqual((await get(port, '/whoami', fine.id)).status, 200);
      await prisma.customerAdminProfile.create({ data: { userId: fine.id, riskLevel: 'none', tags: ['shared-login-ok'] } });
      await flagSharedLogin(fine.id, 9);
      assert.strictEqual((await prisma.customerAdminProfile.findUnique({ where: { userId: fine.id } })).riskLevel, 'none');
      await prisma.customerAdminProfile.deleteMany({ where: { userId: { in: [seller.id, fine.id] } } });
    });

    await test('an unexpected failure names the stage and code in the reference, never the message', async () => {
      const carol = makeUser('Carol');
      created.push(carol.id);
      const realFindFirst = prisma.teamMember.findFirst.bind(prisma.teamMember);
      prisma.teamMember.findFirst = async () => { throw new TypeError('secret internal detail xyz'); };
      const r = await get(port, '/whoami', carol.id);
      prisma.teamMember.findFirst = realFindFirst;
      assert.strictEqual(r.status, 500);
      assert.match(r.json.error, /AUTH-TRACE-\d+ \(team_lookup\/TypeError\)/);
      assert.ok(!/secret internal detail/.test(r.json.error));
    });
  } finally {
    prisma.user.upsert = realUpsert;
    prisma.user.update = realUpdate;
    server.close();
    await prisma.user.deleteMany({ where: { id: { in: created } } }).catch(() => {});
  }

  console.log(`\nrequireAuth session resolver: ${passed}/${total} passed`);
  await prisma.$disconnect().catch(() => {});
  process.exit(passed === total ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
