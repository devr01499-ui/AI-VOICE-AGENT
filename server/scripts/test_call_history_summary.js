require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * U5 (docs/COMPETITOR_GAP_BOLNA.md 9.3): Call History shows a KPI strip (calls, billed minutes,
 * average call, connect rate) for the WHOLE filtered list, not only the rows loaded on the page.
 * GET /calls?summary=1 returns those totals on the first page. Billed minutes follow the billing
 * rule: every started minute of a connected call, at least 1; a call that never connected is free.
 *
 * Production route handler against the local TEST database.
 * Run: npm run test:call-history-summary   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const { prisma } = require('../dist/lib/prisma');
const callsRouter = require('../dist/routes/calls');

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
/** The route's own handler (the last in its chain: auth and limiter are tested elsewhere). */
function list(userId, query = {}) {
  const layer = callsRouter.default.stack.find((l) => l.route && l.route.path === '/' && l.route.methods.get);
  const handler = layer.route.stack[layer.route.stack.length - 1].handle;
  return new Promise((resolve) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ status: this.statusCode, body: b }); return this; } };
    handler({ userId, headers: {}, params: {}, query }, res, (e) => resolve({ status: 500, body: String(e) }));
  });
}

async function main() {
  console.log('\n--- CALL HISTORY KPI SUMMARY ---');
  const userId = crypto.randomUUID();
  const otherId = crypto.randomUUID();
  for (const id of [userId, otherId]) {
    await prisma.user.create({ data: { id, email: `${id}@example.org`, fullName: 'Summary Test', passwordHash: 'x', accountType: 'starter' } });
  }
  const agent = await prisma.agent.create({ data: { userId, name: 'Summary Agent', status: 'active', agentType: 'prompt', systemPrompt: 'Test.', agentConfig: '{}', direction: 'outbound' } });
  const otherAgent = await prisma.agent.create({ data: { userId: otherId, name: 'Other Agent', status: 'active', agentType: 'prompt', systemPrompt: 'Test.', agentConfig: '{}', direction: 'outbound' } });

  // 6 calls for this user: 4 connected (95 s, 95 s, 30 s, 61 s) and 2 that never connected.
  const rows = [
    { durationSeconds: 95, status: 'completed', callDirection: 'outbound' },
    { durationSeconds: 95, status: 'completed', callDirection: 'inbound' },
    { durationSeconds: 30, status: 'completed', callDirection: 'outbound' },
    { durationSeconds: 61, status: 'completed', callDirection: 'outbound' },
    { durationSeconds: 0, status: 'no_answer', callDirection: 'outbound' },
    { durationSeconds: null, status: 'failed', callDirection: 'outbound' },
  ];
  for (const r of rows) {
    await prisma.call.create({ data: { ...r, userId, agentId: agent.id, recipientPhoneNumber: '+919812345678' } });
  }
  // Another workspace's long call must never count.
  await prisma.call.create({ data: { userId: otherId, agentId: otherAgent.id, recipientPhoneNumber: '+919812345679', durationSeconds: 600, status: 'completed' } });

  await test('totals cover the whole list, not just the page: 6 calls even with limit=2', async () => {
    const r = await list(userId, { summary: '1', limit: '2' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.data.length, 2);
    assert.deepStrictEqual(r.body.summary, {
      calls: 6,
      connected: 4,
      connectRatePct: 66.7,
      // 95 s -> 2, 95 s -> 2, 30 s -> 1, 61 s -> 2; unconnected calls -> 0
      billedMinutes: 7,
      talkSeconds: 281,
      averageSeconds: 70,
    });
  });

  await test('filters apply to the totals (inbound only)', async () => {
    const r = await list(userId, { summary: '1', direction: 'inbound' });
    assert.deepStrictEqual(r.body.summary, { calls: 1, connected: 1, connectRatePct: 100, billedMinutes: 2, talkSeconds: 95, averageSeconds: 95 });
  });

  await test('no calls in the filter: zeros, no division by zero', async () => {
    const r = await list(userId, { summary: '1', status: 'busy' });
    assert.deepStrictEqual(r.body.summary, { calls: 0, connected: 0, connectRatePct: 0, billedMinutes: 0, talkSeconds: 0, averageSeconds: 0 });
  });

  await test('only on request and only on the first page (load older calls does not recount)', async () => {
    const plain = await list(userId, {});
    assert.strictEqual(plain.body.summary, undefined);
    const older = await list(userId, { summary: '1', offset: '2' });
    assert.strictEqual(older.body.summary, undefined);
  });

  await test('another workspace sees only its own call', async () => {
    const r = await list(otherId, { summary: '1' });
    assert.deepStrictEqual(r.body.summary, { calls: 1, connected: 1, connectRatePct: 100, billedMinutes: 10, talkSeconds: 600, averageSeconds: 600 });
  });

  await prisma.call.deleteMany({ where: { userId: { in: [userId, otherId] } } });
  await prisma.agent.deleteMany({ where: { userId: { in: [userId, otherId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [userId, otherId] } } });

  console.log(`\n${passed}/${total} passed`);
  await prisma.$disconnect();
  process.exit(passed === total ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
