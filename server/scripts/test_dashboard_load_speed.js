require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Dashboard load speed (owner 2026-12-19: "can you make the pages load fast, it's taking some time").
 * Production route handlers against the local TEST database.
 *
 *  L1  GET /agents returns an exact callCount per agent, counted by the database. The Agents page used
 *      to download the last 100 calls only to count them in the browser, which was slow and wrong for
 *      an agent with more than 100 calls. Another workspace's calls never count.
 *  L2  GET /calls says which calls have a transcript (stored transcript, live segments, empty "[]",
 *      none) exactly as before...
 *  L3  ...without loading any transcript text or unused columns from the database. It used to read
 *      every column plus the full transcript of up to 100 calls on every Call History / Agents open.
 * Run: node scripts/test_dashboard_load_speed.js   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const { prisma } = require('../dist/lib/prisma');
const callsRouter = require('../dist/routes/calls');
const agentsRouter = require('../dist/routes/agents');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}
function handlerOf(router, path) {
  const layer = router.default.stack.find((l) => l.route && l.route.path === path && l.route.methods.get);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}
function get(handler, userId, query = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ status: this.statusCode, body: b }); return this; } };
    handler({ userId, user: { id: userId }, headers: {}, params: {}, query }, res, (e) => resolve({ status: 500, body: String(e) }));
  });
}

async function main() {
  console.log('\n--- DASHBOARD LOAD SPEED ---');
  const listAgents = handlerOf(agentsRouter, '/');
  const listCalls = handlerOf(callsRouter, '/');
  const userId = crypto.randomUUID();
  const otherId = crypto.randomUUID();
  for (const id of [userId, otherId]) {
    await prisma.user.create({ data: { id, email: `${id}@example.org`, fullName: 'Load Speed Test', passwordHash: 'x', accountType: 'starter' } });
  }
  const mk = (uid, name) => prisma.agent.create({ data: { userId: uid, name, status: 'active', agentType: 'prompt', systemPrompt: 'Test.', agentConfig: '{}', direction: 'outbound' } });
  const busy = await mk(userId, 'Busy Agent');
  const quiet = await mk(userId, 'Quiet Agent');
  const other = await mk(otherId, 'Other Agent');
  const call = (uid, agentId, extra = {}) => prisma.call.create({ data: { userId: uid, agentId, recipientPhoneNumber: '+919812345678', status: 'completed', durationSeconds: 40, ...extra } });

  // 105 calls for the busy agent (more than the old 100-call window), none for the quiet one.
  await prisma.call.createMany({ data: Array.from({ length: 105 }, () => ({ userId, agentId: busy.id, recipientPhoneNumber: '+919812345678', status: 'completed', durationSeconds: 30 })) });
  await call(otherId, other.id);

  await test('L1 agents list: exact call count per agent, other workspaces never counted', async () => {
    const r = await get(listAgents, userId);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    const byId = Object.fromEntries(r.body.data.map((a) => [a.id, a]));
    assert.strictEqual(byId[busy.id].callCount, 105, 'more than 100 calls are all counted');
    assert.strictEqual(byId[quiet.id].callCount, 0);
    assert.ok(!byId[other.id], 'another workspace\'s agent is not listed');
    assert.strictEqual(r.body.count, 2);
  });

  // Transcript cases, newest first so they are on the first page.
  const later = (s) => new Date(Date.now() + s * 1000);
  const withText = await call(userId, quiet.id, { createdAt: later(10) });
  await prisma.execution.create({ data: { callId: withText.id, transcript: JSON.stringify([{ role: 'agent', text: 'x'.repeat(200000) }]) } });
  const emptyArr = await call(userId, quiet.id, { createdAt: later(9) });
  await prisma.execution.create({ data: { callId: emptyArr.id, transcript: '[]', recordingUrl: null } });
  const segs = await call(userId, quiet.id, { createdAt: later(8) });
  await prisma.transcriptSegment.create({ data: { callId: segs.id, speaker: 'agent', content: 'Hello', startTime: 0, sequenceNumber: 1 } });
  const none = await call(userId, quiet.id, { createdAt: later(7) });

  await test('L2 calls list: "has transcript" is right for stored text, live segments, "[]" and none', async () => {
    const r = await get(listCalls, userId, { limit: '10' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    const byId = Object.fromEntries(r.body.data.map((c) => [c.id, c]));
    assert.strictEqual(byId[withText.id].hasTranscript, true);
    assert.strictEqual(byId[emptyArr.id].hasTranscript, false);
    assert.strictEqual(byId[segs.id].hasTranscript, true);
    assert.strictEqual(byId[none.id].hasTranscript, false);
    assert.strictEqual(byId[none.id].agentName, 'Quiet Agent');
    assert.ok(!JSON.stringify(r.body).includes('xxxxxxxxxx'), 'transcript text never sent in the list');
  });

  await test('L3 calls list: no transcript text and no unused columns are read from the database', async () => {
    const seen = [];
    const realCall = prisma.call.findMany.bind(prisma.call);
    const realExec = prisma.execution.findMany.bind(prisma.execution);
    prisma.call.findMany = (args) => { seen.push(['call', args]); return realCall(args); };
    prisma.execution.findMany = (args) => { seen.push(['execution', args]); return realExec(args); };
    try {
      const t0 = Date.now();
      const r = await get(listCalls, userId, { limit: '100' });
      console.log(`    (list of 100 with one 200 KB transcript: ${Date.now() - t0} ms on the test database)`);
      assert.strictEqual(r.status, 200);
    } finally {
      delete prisma.call.findMany;
      delete prisma.execution.findMany;
      if (prisma.call.findMany !== realCall) prisma.call.findMany = realCall;
      if (prisma.execution.findMany !== realExec) prisma.execution.findMany = realExec;
    }
    const listQuery = seen.find(([m]) => m === 'call');
    assert.ok(listQuery, 'the list query ran');
    const args = listQuery[1];
    assert.ok(!args.include, 'no include: it reads every column of every call');
    assert.ok(args.select, 'only chosen columns');
    for (const col of ['userData', 'webhookUrl', 'telemetryId']) assert.ok(!args.select[col], `${col} is not read`);
    assert.ok(!(args.select.execution && args.select.execution.select && args.select.execution.select.transcript), 'transcript text is not read');
    for (const [m, a] of seen.filter(([m]) => m === 'execution')) {
      assert.ok(a.select && !a.select.transcript, `${m} query returns ids only`);
    }
  });

  await prisma.user.deleteMany({ where: { id: { in: [userId, otherId] } } }).catch(() => {});
  console.log(`\n${passed}/${total} passed`);
  await prisma.$disconnect();
  process.exit(passed === total ? 0 : 1);
}
main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
