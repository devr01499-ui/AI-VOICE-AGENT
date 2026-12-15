require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Phase 8 (issue B10): batch calling compliance and restart safety.
 *  - Calling hours: no platform-wide window (owner decision 2026-12-15); a campaign that sets its
 *    own hours is held to them.
 *  - Retries: at most 3 attempts per person, at least 10 minutes apart, whatever the campaign says.
 *  - After a restart, a recipient whose call is still going on is never dialled again; an ended
 *    call decides the outcome; only a call that was never placed goes back to pending.
 *  - Campaigns paused because their own calling hours closed resume by themselves when they reopen;
 *    campaigns paused under the old 09:00–21:00 rule resume at once.
 *
 * Production BatchService against the local TEST database; no calls are placed (dispatch off).
 * Run: npm run test:batch-compliance   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const { prisma } = require('../dist/lib/prisma');
const { BatchService, resolveRetryPolicy, MAX_ATTEMPTS_CAP, MIN_RETRY_INTERVAL_MS, CALLING_WINDOW_PAUSE_PREFIX } = require('../dist/services/BatchService');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`);
  }
}
/** A Date for the given IST wall-clock time today. */
const ist = (h, m = 0) => new Date(Date.UTC(2026, 10, 18, h, m) - 5.5 * 3600 * 1000);
const allowed = (cfg, h, m) => BatchService.isWithinCallingWindow(cfg === undefined ? undefined : JSON.stringify(cfg), ist(h, m)).allowed;

async function main() {
  console.log('\n--- BATCH CALLING COMPLIANCE (B10) ---');

  await test('calling hours: no platform window, campaigns dial at any hour (owner decision 2026-12-15)', async () => {
    const saved = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production'; // no hidden switch: same answer in production
    try {
      for (const [h, m] of [[2, 0], [8, 59], [9, 0], [20, 59], [21, 0], [23, 30]]) {
        assert.strictEqual(allowed(undefined, h, m), true, `default must allow ${h}:${m} IST`);
      }
      assert.strictEqual(allowed({ ignoreCallingHours: true }, 23, 0), true);
      assert.strictEqual(allowed({}, 3, 0), true);
    } finally {
      process.env.NODE_ENV = saved;
    }
  });

  await test('a campaign that sets its own hours is held to them; invalid or empty hours mean no limit', async () => {
    assert.strictEqual(allowed({ startHour: 10, endHour: 18 }, 9, 30), false, 'own start respected');
    assert.strictEqual(allowed({ startHour: 10, endHour: 18 }, 17, 59), true);
    assert.strictEqual(allowed({ startHour: 10, endHour: 18 }, 18, 0), false, 'own end respected');
    assert.strictEqual(allowed({ startHour: 0, endHour: 24 }, 23, 59), true);
    assert.strictEqual(allowed({ startHour: 20, endHour: 10 }, 12, 0), true, 'an empty window must not block a campaign forever');
    assert.strictEqual(allowed({ startHour: -5, endHour: 30 }, 3, 0), true, 'out-of-range hours ignored');
    assert.strictEqual(BatchService.isWithinCallingWindow('not json', ist(3, 0)).allowed, true);
  });

  await test('retries: at most 3 attempts, at least 10 minutes apart', async () => {
    assert.deepStrictEqual(resolveRetryPolicy(JSON.stringify({ maxAttempts: 50, intervalMinutes: 1 })), { maxAttempts: MAX_ATTEMPTS_CAP, retryIntervalMs: MIN_RETRY_INTERVAL_MS });
    assert.deepStrictEqual(resolveRetryPolicy('{}'), { maxAttempts: 3, retryIntervalMs: 30 * 60 * 1000 });
    assert.deepStrictEqual(resolveRetryPolicy({ maxAttempts: 0, intervalMs: 60 * 60 * 1000 }), { maxAttempts: 1, retryIntervalMs: 60 * 60 * 1000 });
    assert.deepStrictEqual(resolveRetryPolicy('not json'), { maxAttempts: 3, retryIntervalMs: 30 * 60 * 1000 });
  });

  await test('contact lists: Indian mobiles only, duplicates dropped, opted-out numbers removed in any format', async () => {
    const { prepareBatchRecipients } = require('../dist/services/BatchService');
    const p = prepareBatchRecipients(
      ['98123 45678', '+91 9812345678', '09812345678', { phoneNumber: '7012345678', name: 'Asha' }, '+1 415 555 0100', '12345', '+44 20 7946 0958', '9000000001', { phone: '8000000002', note: 'x'.repeat(3000) }],
      ['+919000000001'] // stored with +91; uploaded without — used to slip through
    );
    assert.deepStrictEqual(p.accepted.map((r) => r.phoneNumber), ['+919812345678', '+917012345678']);
    assert.strictEqual(p.accepted[1].name, 'Asha', 'per-contact data kept');
    assert.strictEqual(p.duplicates, 2);
    assert.strictEqual(p.optedOut, 1);
    assert.strictEqual(p.invalid, 4, 'US, short, UK numbers and oversized contact data refused');
  });

  await test('campaign creation: size cap, account-scoped idempotency, prepared list is what gets stored', async () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../src/routes/calendar.ts'), 'utf8');
    const route = src.slice(src.indexOf("router.post('/batches'"), src.indexOf("router.post('/batches'") + 12000);
    assert.ok(route.includes('where: { idempotencyKey, userId }'), 'idempotency lookup must be scoped to the account');
    assert.ok(route.includes('recipients.length > MAX_BATCH_RECIPIENTS'));
    assert.ok(route.includes('prepareBatchRecipients(recipients'));
    assert.ok(!/optedOutDigitsSet/.test(route), 'old raw-digit opt-out matching removed');
  });

  // Fixture for recovery tests.
  const userId = crypto.randomUUID();
  await prisma.user.create({ data: { id: userId, email: `${userId}@example.org`, fullName: 'Batch Test', passwordHash: 'x', accountType: 'starter' } });
  const agent = await prisma.agent.create({ data: { userId, name: 'Batch agent' } });
  const longAgo = new Date(Date.now() - 60 * 60 * 1000);

  await test('after a restart: a live call is never re-dialled; ended calls decide; unplaced calls go back to pending', async () => {
    const batch = await prisma.batch.create({ data: { userId, agentId: agent.id, name: 'Recovery', status: 'paused', statusReason: 'Paused by user' } });
    const mkCall = (status, extra = {}) => prisma.call.create({ data: { agentId: agent.id, userId, batchId: batch.id, recipientPhoneNumber: extra.to || '+919800000001', status, ...extra.data } });
    const live = await mkCall('in_progress');
    const ended = await mkCall('completed', { to: '+919800000002', data: { startTime: longAgo, durationSeconds: 95 } });
    const liveNoId = await mkCall('ringing', { to: '+919800000004' });
    const rLive = await prisma.batchRecipient.create({ data: { batchId: batch.id, phoneNumber: '+919800000001', status: 'in_progress', callId: live.id, attempts: 1, lastAttemptAt: longAgo } });
    const rEnded = await prisma.batchRecipient.create({ data: { batchId: batch.id, phoneNumber: '+919800000002', status: 'in_progress', callId: ended.id, attempts: 1, lastAttemptAt: longAgo } });
    const rNever = await prisma.batchRecipient.create({ data: { batchId: batch.id, phoneNumber: '+919800000003', status: 'in_progress', attempts: 0, lastAttemptAt: longAgo } });
    // Crash between placing the call and saving its id: the call exists, the recipient has no callId.
    const rLiveNoId = await prisma.batchRecipient.create({ data: { batchId: batch.id, phoneNumber: '+919800000004', status: 'in_progress', attempts: 0, lastAttemptAt: new Date(liveNoId.createdAt.getTime() - 1000) } });
    // lastAttemptAt must be older than the stuck threshold for recovery to look at it.
    await prisma.batchRecipient.update({ where: { id: rLiveNoId.id }, data: { lastAttemptAt: longAgo } });
    await prisma.call.update({ where: { id: liveNoId.id }, data: { createdAt: new Date(longAgo.getTime() + 1000) } });

    await BatchService.recoverStaleBatches({ dispatch: false });
    const get = async (r) => prisma.batchRecipient.findUnique({ where: { id: r.id } });
    assert.strictEqual((await get(rLive)).status, 'in_progress', 'a call still going on must not be re-dialled');
    assert.strictEqual((await get(rEnded)).status, 'completed', 'an answered call completes the recipient');
    assert.strictEqual((await get(rNever)).status, 'pending', 'a call never placed goes back to pending');
    assert.strictEqual((await get(rLiveNoId)).status, 'in_progress', 'a live call found by number must not be re-dialled');
  });

  await test('a campaign paused by its own closed hours resumes when they reopen; old 9-9 pauses resume at once; a user pause does not', async () => {
    const reason = `${CALLING_WINDOW_PAUSE_PREFIX} (09:00 - 21:00 IST). Resumes automatically when calling hours open.`;
    const ownHours = JSON.stringify({ startHour: 9, endHour: 21 });
    const byWindow = await prisma.batch.create({ data: { userId, agentId: agent.id, name: 'Night', status: 'paused', statusReason: reason, scheduleConfig: ownHours } });
    const legacy = await prisma.batch.create({ data: { userId, agentId: agent.id, name: 'Old rule', status: 'paused', statusReason: reason } });
    const byUser = await prisma.batch.create({ data: { userId, agentId: agent.id, name: 'Manual', status: 'paused', statusReason: 'Paused by user' } });
    const status = async (b) => (await prisma.batch.findUnique({ where: { id: b.id } })).status;
    await BatchService.recoverStaleBatches({ now: ist(22, 0), dispatch: false });
    assert.strictEqual(await status(byWindow), 'paused', 'still outside its own hours');
    assert.strictEqual(await status(legacy), 'running', 'paused only by the removed platform window: resumes at night too');
    await BatchService.recoverStaleBatches({ now: ist(9, 5), dispatch: false });
    assert.strictEqual(await status(byWindow), 'running');
    assert.strictEqual(await status(byUser), 'paused', 'a user pause is never resumed automatically');
    await prisma.batch.updateMany({ where: { id: { in: [byWindow.id, legacy.id] } }, data: { status: 'cancelled' } });
  });

  console.log(`\nBATCH COMPLIANCE: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed\n`);
  await prisma.$disconnect().catch(() => {});
  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal error in batch compliance tests:', err);
  process.exit(1);
});
