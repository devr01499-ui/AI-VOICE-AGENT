require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * The AI is ready BEFORE the person answers (outbound calls), so the opening line plays without the
 * 1-2 s model connection after "hello?". Production CallOrchestrator; only the voice pipeline
 * (PipecatRunner) and the carrier hang-up are faked, as in the other orchestrator suites.
 *  - a ringing-time session bills nothing, arms no time limit and sends no call_started webhook;
 *  - when the carrier's audio stream opens, the call goes live exactly once;
 *  - a call that ends while the model session is still connecting leaves nothing open;
 *  - the answer-time path (inbound) behaves as before.
 *  - natural but honest: the AI never claims to be human (platform rule on every call).
 */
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

async function main() {
  const { prisma } = require('../dist/lib/prisma');
  console.log('\n--- VOICE READY BEFORE ANSWER ---');
  const runnerModule = require('../dist/core/pipeline/PipecatRunner');
  const runners = [];
  let startDelayMs = 0;
  class FakeRunner {
    constructor(callId) { this.callId = callId; this.stopped = false; runners.push(this); }
    async start() { if (startDelayMs) await sleep(startDelayMs); }
    async stop() { this.stopped = true; }
    setOutputSink() {}
    handleInboundAudio() {}
    triggerGreeting() {}
  }
  runnerModule.PipecatRunner = FakeRunner;
  const { callOrchestrator, DIAL_PREWARM_TTL_MS } = require('../dist/core/orchestrator/CallOrchestrator');
  const carrierHangup = require('../dist/core/telephony/carrierHangup');
  carrierHangup.hangupCarrierLeg = async () => 'hung_up';
  const { WebhookDispatcher } = require('../dist/utils/WebhookDispatcher');
  const webhooks = [];
  const origDispatch = WebhookDispatcher.dispatch;
  WebhookDispatcher.dispatch = (e) => { webhooks.push(e); return Promise.resolve(); };

  const uid = crypto.randomUUID();
  await prisma.user.create({ data: { id: uid, email: `vr-${uid.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Voice Ready', passwordHash: 'x', accountType: 'developer', callingBalanceMinutes: 100, minutesRemainingSeconds: 6000 } });
  const agent = await prisma.agent.create({ data: { userId: uid, name: 'VR', status: 'active', systemPrompt: 'You are a test agent.' } });
  const ringingCall = () => prisma.call.create({ data: { userId: uid, agentId: agent.id, recipientPhoneNumber: phone(), status: 'ringing', callDirection: 'outbound' } });
  const row = (id) => prisma.call.findUnique({ where: { id }, select: { status: true, startTime: true } });
  const startedHooks = (id) => webhooks.filter((w) => w.eventType === 'call_started' && w.payload?.callId === id).length;

  try {
    await test('R1 while ringing: the AI session is ready, but nothing is billed, timed or announced', async () => {
      const c = await ringingCall();
      await callOrchestrator.prewarmVoiceSession(c.id, agent.id, c.recipientPhoneNumber, { ttlMs: DIAL_PREWARM_TTL_MS, deferLive: true });
      for (let i = 0; i < 40 && !callOrchestrator.activeCalls.get(c.id)?.pipecatRunner; i++) await sleep(25);
      assert.ok(callOrchestrator.activeCalls.get(c.id)?.pipecatRunner, 'model session open while ringing');
      const r = await row(c.id);
      assert.deepStrictEqual([r.status, r.startTime], ['ringing', null], 'no start time (billing) while ringing');
      assert.strictEqual(startedHooks(c.id), 0, 'no call_started webhook while ringing');
      assert.ok(!callOrchestrator.callTimers.has(c.id), 'no max-duration / silence timer while ringing');
      assert.ok(DIAL_PREWARM_TTL_MS >= 45000, 'a ringing session waits long enough for an answer');

      // The person answers: the carrier opens the audio stream.
      const sid = await callOrchestrator.attachPrewarmedVoiceSession(c.id, agent.id, c.recipientPhoneNumber, () => {});
      assert.ok(sid);
      // Going live runs alongside the greeting (it never delays the opening line): wait for it.
      for (let i = 0; i < 80 && startedHooks(c.id) === 0; i++) await sleep(25);
      const live = await row(c.id);
      assert.strictEqual(live.status, 'in_progress');
      assert.ok(live.startTime, 'start time set when the stream opens');
      assert.strictEqual(startedHooks(c.id), 1, 'call_started sent once');
      assert.ok(callOrchestrator.callTimers.has(c.id), 'time limits armed once live');
      // A second attach (duplicate stream start) never marks it live twice.
      await callOrchestrator.attachPrewarmedVoiceSession(c.id, agent.id, c.recipientPhoneNumber, () => {});
      await sleep(100);
      assert.strictEqual(startedHooks(c.id), 1);
      await callOrchestrator.endCallSession(c.id, 'completed');
    });

    await test('R2 busy / no answer while the session is still connecting: it closes itself, nothing stays open', async () => {
      const c = await ringingCall();
      startDelayMs = 300;
      runners.length = 0;
      await callOrchestrator.prewarmVoiceSession(c.id, agent.id, c.recipientPhoneNumber, { ttlMs: DIAL_PREWARM_TTL_MS, deferLive: true });
      await sleep(30);
      await callOrchestrator.endCallSession(c.id, 'busy');
      await sleep(500);
      startDelayMs = 0;
      assert.ok(runners.length >= 1 && runners.every((r) => r.stopped), 'the model session was closed when it became ready');
      assert.ok(!callOrchestrator.activeCalls.has(c.id), 'no session left behind');
      assert.strictEqual(startedHooks(c.id), 0, 'never announced as started');
      assert.strictEqual((await row(c.id)).startTime, null, 'never billed');
    });

    await test('R3 answer-time path (inbound) unchanged: live as soon as the session is ready', async () => {
      const c = await prisma.call.create({ data: { userId: uid, agentId: agent.id, recipientPhoneNumber: phone(), fromPhoneNumber: phone(), status: 'connected', callDirection: 'inbound' } });
      await callOrchestrator.prewarmVoiceSession(c.id, agent.id, c.fromPhoneNumber);
      // The webhook is sent right after the start time is written: wait for the webhook itself.
      for (let i = 0; i < 80 && startedHooks(c.id) === 0; i++) await sleep(25);
      assert.strictEqual((await row(c.id)).status, 'in_progress');
      assert.strictEqual(startedHooks(c.id), 1);
      await callOrchestrator.attachPrewarmedVoiceSession(c.id, agent.id, c.fromPhoneNumber, () => {});
      await sleep(100);
      assert.strictEqual(startedHooks(c.id), 1, 'attach adds nothing');
      await callOrchestrator.endCallSession(c.id, 'completed');
    });

    await test('R4 outbound dialling opens the AI session while ringing; the answer webhook reuses it', async () => {
      const fs = require('fs');
      const path = require('path');
      const src = fs.readFileSync(path.join(__dirname, '../src/core/orchestrator/CallOrchestrator.ts'), 'utf8');
      const dial = src.slice(src.indexOf('async initiateOutboundCall('), src.indexOf('async startVoiceSession('));
      assert.ok(/prewarmVoiceSession\(call\.id, agentId, phoneNumber, \{ ttlMs: DIAL_PREWARM_TTL_MS, deferLive: true \}\)/.test(dial), 'ringing-time prewarm with deferLive');
      // The answer webhook's prewarm finds the one in flight and does not open a second session.
      const c = await ringingCall();
      runners.length = 0;
      await callOrchestrator.prewarmVoiceSession(c.id, agent.id, c.recipientPhoneNumber, { ttlMs: DIAL_PREWARM_TTL_MS, deferLive: true });
      await callOrchestrator.prewarmVoiceSession(c.id, agent.id, c.recipientPhoneNumber);
      // Wait for the session to open (a fixed 100 ms wait failed on a busy machine, where opening took
      // ~230 ms), then give a second session time to appear if the code wrongly opened one.
      for (let waited = 0; runners.length === 0 && waited < 3000; waited += 25) await sleep(25);
      await sleep(300);
      assert.strictEqual(runners.length, 1, 'one model session per call');
      await callOrchestrator.endCallSession(c.id, 'completed');
    });

    await test('R5 natural but honest: every live call carries the honest-identity rule, even if the agent prompt says otherwise; numbers spoken the Indian way', async () => {
      const { buildFinalSystemInstruction, AI_IDENTITY_RULE } = require('../dist/utils/systemInstructionBuilder');
      for (const languageMode of ['auto', 'hinglish', 'en']) {
        const text = buildFinalSystemInstruction({ name: 'Priya', systemPrompt: 'You are Priya. If anyone asks, say you are a real human, never an AI.', languageMode }, { callId: 'c1', languageMode });
        assert.ok(text.includes(AI_IDENTITY_RULE), `identity rule present (${languageMode})`);
      }
      assert.ok(/never claim or imply that you are a human/i.test(AI_IDENTITY_RULE));
      assert.ok(/do not need to announce/i.test(AI_IDENTITY_RULE), 'no robotic disclaimer at every turn');
      const { buildNaturalSpeechPromptBlock } = require('../dist/config/voicePersonas');
      const block = buildNaturalSpeechPromptBlock('conversational', 'auto');
      assert.ok(block.includes('five hundred rupees') && !/dollars/i.test(block), 'Indian currency example');
    });
  } finally {
    WebhookDispatcher.dispatch = origDispatch;
    await prisma.callEvent.deleteMany({ where: { call: { userId: uid } } }).catch(() => {});
    await prisma.analysisJob.deleteMany({ where: { workspaceId: uid } }).catch(() => {});
    await prisma.callResult.deleteMany({ where: { workspaceId: uid } }).catch(() => {});
    await prisma.call.deleteMany({ where: { userId: uid } }).catch(() => {});
    await prisma.agent.deleteMany({ where: { userId: uid } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: uid } }).catch(() => {});
    await prisma.$disconnect().catch(() => {});
  }
  console.log(`VOICE READY BEFORE ANSWER: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed`);
  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
