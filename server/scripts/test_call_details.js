require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * U6 (docs/COMPETITOR_GAP_BOLNA.md 9.3): the call detail explains what happened.
 *  - Agent snapshot: the settings a call ran with are saved (one version per distinct content),
 *    linked to the call, without secrets; written by the real orchestrator when the session starts.
 *  - Webhook delivery: every send of call_started / call_ended / call_analyzed for a call is kept
 *    (host only, result, HTTP code, tries), not the per-turn transcript_updated.
 *  - GET /calls/:id/details returns who ended the call, the reason, deliveries and snapshots,
 *    for the call's own workspace only.
 *
 * Production code against the local TEST database. The model session (PipecatRunner) and the
 * carrier hang-up are faked as in the other orchestrator suites; every outside request is blocked.
 * Run: npm run test:call-details   (part of npm run test:security)
 */
for (const k of Object.keys(process.env)) if (/^(VOBIZ|PLIVO)_/.test(k)) process.env[k] = '';
const assert = require('assert');
const crypto = require('crypto');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const phone = () => `+9198${Math.floor(10000000 + Math.random() * 89999999)}`;

// Only the test webhook receiver answers; anything else (LLM, carriers, email) is refused.
const HOOK = 'https://93.184.216.34/hooks/claritiy?token=SECRET-QUERY-TOKEN';
let hookStatus = 200;
const hookHits = [];
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith('https://93.184.216.34/')) {
    hookHits.push({ url: u, event: init?.headers?.['X-Claritiy-Event'] });
    return new Response('{}', { status: hookStatus });
  }
  throw new Error(`blocked outside request in test: ${u.slice(0, 60)}`);
};

async function main() {
  const { prisma } = require('../dist/lib/prisma');
  console.log('\n--- CALL DETAILS: SNAPSHOT, WEBHOOKS, WHO ENDED ---');
  const runnerModule = require('../dist/core/pipeline/PipecatRunner');
  class FakeRunner {
    constructor(callId) { this.callId = callId; }
    async start() {}
    async stop() {}
    setOutputSink() {}
    handleInboundAudio() {}
    triggerGreeting() {}
  }
  runnerModule.PipecatRunner = FakeRunner;
  const { callOrchestrator } = require('../dist/core/orchestrator/CallOrchestrator');
  require('../dist/core/telephony/carrierHangup').hangupCarrierLeg = async () => 'hung_up';
  const { WebhookDispatcher, clearWebhookCacheForTests } = require('../dist/utils/WebhookDispatcher');
  const { AgentSnapshotService } = require('../dist/services/AgentSnapshotService');
  const callsRouter = require('../dist/routes/calls');
  const details = (userId, id) => {
    const layer = callsRouter.default.stack.find((l) => l.route && l.route.path === '/:id/details' && l.route.methods.get);
    const handler = layer.route.stack[layer.route.stack.length - 1].handle;
    return new Promise((resolve) => {
      const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ status: this.statusCode, body: b }); return this; } };
      handler({ userId, headers: {}, params: { id }, query: {} }, res, (e) => resolve({ status: 500, body: String(e) }));
    });
  };

  const uid = crypto.randomUUID();
  const other = crypto.randomUUID();
  await prisma.user.create({ data: { id: uid, email: `cd-${uid.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Call Details', passwordHash: 'x', accountType: 'developer', callingBalanceMinutes: 100, minutesRemainingSeconds: 6000 } });
  await prisma.user.create({ data: { id: other, email: `cd-${other.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Other', passwordHash: 'x', accountType: 'developer' } });
  const cfg = {
    webhooks: { url: HOOK, events: ['call_started', 'call_ended', 'call_analyzed', 'transcript_updated'], secret: 'whsec_TOPSECRET' },
    functions: [{ name: 'book_slot', url: 'https://93.184.216.34/fn', headers: { Authorization: 'Bearer FN-SECRET' } }],
    knowledgeBaseIds: ['kb1', 'kb2'],
  };
  const agent = await prisma.agent.create({ data: { userId: uid, name: 'Clinic Booker', status: 'active', agentType: 'prompt', systemPrompt: 'You book appointments for Lotus Dental. Version A.', firstMessage: 'Namaste, Lotus Dental here.', agentConfig: JSON.stringify(cfg) } });
  const newCall = () => prisma.call.create({ data: { userId: uid, agentId: agent.id, recipientPhoneNumber: phone(), fromPhoneNumber: phone(), status: 'connected', callDirection: 'inbound' } });
  const snapEvents = (callId) => prisma.callEvent.findMany({ where: { callId, eventType: 'agent_snapshot' } });
  const waitFor = async (fn, ms = 4000) => { for (let i = 0; i < ms / 25; i++) { if (await fn()) return true; await sleep(25); } return false; };

  try {
    let first;
    await test('a real call start saves the agent settings it runs with, linked to the call', async () => {
      first = await newCall();
      await callOrchestrator.prewarmVoiceSession(first.id, agent.id, first.fromPhoneNumber);
      assert.ok(await waitFor(async () => (await snapEvents(first.id)).length === 1), 'agent_snapshot event written');
      const ev = JSON.parse((await snapEvents(first.id))[0].payload);
      assert.strictEqual(ev.version, 1);
      const v = await prisma.agentVersion.findUnique({ where: { id: ev.agentVersionId } });
      const s = JSON.parse(v.agentConfig);
      assert.strictEqual(s.systemPrompt, 'You book appointments for Lotus Dental. Version A.');
      assert.strictEqual(s.firstMessage, 'Namaste, Lotus Dental here.');
      assert.deepStrictEqual(s.functions, ['book_slot']);
      assert.strictEqual(s.knowledgeBaseDocs, 2);
      assert.ok(s.voice, 'resolved voice saved');
      assert.ok(!/TOPSECRET|FN-SECRET|SECRET-QUERY-TOKEN/.test(v.agentConfig), 'no secrets in the snapshot');
    });

    await test('the call end is recorded with who ended it, and its webhook sends are listed (host only)', async () => {
      await waitFor(async () => (await prisma.callEvent.count({ where: { callId: first.id, eventType: 'webhook_delivery' } })) >= 1);
      await callOrchestrator.endCallSession(first.id, 'caller_hangup');
      assert.ok(await waitFor(async () => (await prisma.callEvent.count({ where: { callId: first.id, eventType: 'webhook_delivery' } })) >= 2), 'call_started and call_ended logged');
      const r = await details(uid, first.id);
      assert.strictEqual(r.status, 200);
      const d = r.body.data;
      assert.strictEqual(d.endReason, 'caller_hangup');
      assert.strictEqual(d.endedBy, 'caller');
      const events = d.webhookDeliveries.map((w) => w.event);
      assert.ok(events.includes('call_started') && events.includes('call_ended'), JSON.stringify(events));
      const ended = d.webhookDeliveries.find((w) => w.event === 'call_ended');
      assert.deepStrictEqual([ended.ok, ended.httpStatus, ended.attempts, ended.host, ended.target], [true, 200, 1, '93.184.216.34', 'agent']);
      assert.ok(!JSON.stringify(d).includes('SECRET'), 'no path/query token, secret or header in the answer');
      assert.strictEqual(d.agentSnapshots.length, 1);
      assert.strictEqual(d.agentSnapshots[0].version, 1);
      assert.strictEqual(d.agentSnapshots[0].agentName, 'Clinic Booker');
      assert.strictEqual(d.agentSnapshots[0].editedSince, false);
    });

    await test('an unchanged agent reuses its version; an edited prompt gets version 2; the old call still shows version 1', async () => {
      const second = await newCall();
      await callOrchestrator.prewarmVoiceSession(second.id, agent.id, second.fromPhoneNumber);
      assert.ok(await waitFor(async () => (await snapEvents(second.id)).length === 1));
      assert.strictEqual(JSON.parse((await snapEvents(second.id))[0].payload).version, 1);
      assert.strictEqual(await prisma.agentVersion.count({ where: { agentId: agent.id } }), 1, 'one stored copy for identical settings');
      await callOrchestrator.endCallSession(second.id, 'completed');

      await sleep(20);
      await prisma.agent.update({ where: { id: agent.id }, data: { systemPrompt: 'You book appointments for Lotus Dental. Version B.' } });
      const third = await newCall();
      await callOrchestrator.prewarmVoiceSession(third.id, agent.id, third.fromPhoneNumber);
      assert.ok(await waitFor(async () => (await snapEvents(third.id)).length === 1));
      assert.strictEqual(JSON.parse((await snapEvents(third.id))[0].payload).version, 2);
      await callOrchestrator.endCallSession(third.id, 'completed');

      const old = (await details(uid, first.id)).body.data.agentSnapshots[0];
      assert.strictEqual(old.version, 1);
      assert.strictEqual(old.settings.systemPrompt, 'You book appointments for Lotus Dental. Version A.');
      assert.strictEqual(old.editedSince, true, 'the old call says the agent was saved again since');
    });

    await test('recording the same call twice (pre-warm, then answer) keeps one snapshot event', async () => {
      const v1 = JSON.parse((await prisma.agentVersion.findFirst({ where: { agentId: agent.id, version: 1 } })).agentConfig);
      const r = await AgentSnapshotService.recordForCall(first.id, { agent: { ...agent, systemPrompt: v1.systemPrompt }, rawConfig: cfg, voice: v1.voice, model: v1.model, temperature: v1.temperature });
      assert.strictEqual(r.version, 1);
      assert.strictEqual((await snapEvents(first.id)).length, 1);
    });

    await test('a failed send is listed with its reason; per-turn transcript updates are not listed', async () => {
      const c = await newCall();
      clearWebhookCacheForTests();
      hookStatus = 400;
      await WebhookDispatcher.dispatch({ agentId: agent.id, userId: uid, eventType: 'call_analyzed', payload: { callId: c.id } });
      await WebhookDispatcher.dispatch({ agentId: agent.id, userId: uid, eventType: 'transcript_updated', payload: { callId: c.id, text: 'hi' } });
      hookStatus = 200;
      const d = (await details(uid, c.id)).body.data;
      assert.strictEqual(d.webhookDeliveries.length, 1, JSON.stringify(d.webhookDeliveries));
      const w = d.webhookDeliveries[0];
      assert.deepStrictEqual([w.event, w.ok, w.httpStatus, w.attempts, w.error], ['call_analyzed', false, 400, 1, 'Answered HTTP 400']);
    });

    await test('another workspace cannot read the details (404)', async () => {
      const r = await details(other, first.id);
      assert.strictEqual(r.status, 404);
    });
  } finally {
    await prisma.callEvent.deleteMany({ where: { call: { userId: uid } } });
    await prisma.call.deleteMany({ where: { userId: uid } });
    await prisma.agentVersion.deleteMany({ where: { agentId: agent.id } });
    await prisma.agent.deleteMany({ where: { userId: uid } });
    await prisma.user.deleteMany({ where: { id: { in: [uid, other] } } }).catch(() => {});
  }

  console.log(`\n${passed}/${total} passed`);
  await prisma.$disconnect();
  process.exit(passed === total ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
