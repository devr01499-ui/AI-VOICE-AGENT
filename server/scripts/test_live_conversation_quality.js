require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
process.env.GEMINI_API_KEY = 'test-only-not-a-real-key'; // after the guard; fake socket only, never reaches Google
/**
 * Live conversation quality (owner report 2026-12-06, desktop test call: "can't hear properly what
 * the user says, can't ignore background noise, can't understand while interrupting, not natural").
 * Checks the real setup frame GeminiLiveProvider sends to Google (desktop test and phone calls):
 *  - turn-taking (Gemini AutomaticActivityDetection): 200 ms of speech before "the caller started
 *    talking" (was 20 ms: any click or cough interrupted the agent), a 500 ms pause before "the caller
 *    finished" (was 200 ms: callers were cut off mid-sentence), 400 ms floor for agents the old
 *    editor saved at 300 ms; agents without an explicit "HIGH" ignore background noise (LOW)
 *  - every call carries the live-conversation rules (noise, unclear audio, interruptions, pauses)
 *  - a fixed language no longer orders the model to "transcribe" in that language
 * Only the Google socket is replaced (it records the setup frame).
 * Run: npm run test:live-conversation   (GEMINI_PROVIDER=<path> runs it against another build)
 */
const { EventEmitter } = require('events');
const sockets = [];
class FakeGoogleSocket extends EventEmitter {
  constructor(url) { super(); this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); setImmediate(() => { this.readyState = 1; this.emit('open'); }); }
  send(data) { const m = JSON.parse(String(data)); this.sent.push(m); if (m.setup) setImmediate(() => this.emit('message', Buffer.from(JSON.stringify({ setupComplete: {} })))); }
  close() { this.readyState = 3; }
  terminate() { this.readyState = 3; }
  ping() {}
}
FakeGoogleSocket.OPEN = 1; FakeGoogleSocket.CLOSED = 3; FakeGoogleSocket.CONNECTING = 0; FakeGoogleSocket.CLOSING = 2;
FakeGoogleSocket.WebSocketServer = class {};
require.cache[require.resolve('ws')] = { id: require.resolve('ws'), filename: require.resolve('ws'), loaded: true, exports: FakeGoogleSocket };

const assert = require('assert');
const crypto = require('crypto');
const { prisma } = require('../dist/lib/prisma');
const { GeminiLiveProvider } = require(process.env.GEMINI_PROVIDER || '../dist/providers/gemini/GeminiLiveProvider');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.log(`  ✗ ${name}\n    ${err && err.message}`); }
}

let uid;
async function setupFor(agentData) {
  const agent = await prisma.agent.create({ data: { userId: uid, name: 'Quality', status: 'active', systemPrompt: 'You are Priya from Lotus Dental.', ...agentData } });
  sockets.length = 0;
  const provider = new GeminiLiveProvider();
  await provider.createSession(
    { callId: `sandbox-${crypto.randomUUID()}`, agentId: agent.id, userId: uid, model: 'models/gemini-3.8-live', instructions: 'You are Priya from Lotus Dental.', voice: 'Puck', tools: [] },
    { onAudio() {}, onTranscript() {}, onError() {}, onClose() {} },
  );
  const frame = sockets[0] && sockets[0].sent.find((m) => m.setup);
  assert.ok(frame, 'setup frame sent');
  return frame.setup;
}
const vad = (setup) => setup.realtimeInputConfig.automaticActivityDetection;
const instruction = (setup) => setup.systemInstruction.parts.map((p) => p.text).join('\n');

async function main() {
  console.log('\n--- LIVE CONVERSATION QUALITY ---');
  uid = crypto.randomUUID();
  await prisma.user.create({ data: { id: uid, email: `lq-${uid.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Live Quality', passwordHash: 'x', accountType: 'developer', callingBalanceMinutes: 100, minutesRemainingSeconds: 6000 } });

  await test('a new agent: background noise is ignored, the caller may pause, a real interruption still stops the agent', async () => {
    const setup = await setupFor({ languageMode: 'hi' });
    const a = vad(setup);
    assert.strictEqual(a.startOfSpeechSensitivity, 'START_SENSITIVITY_LOW');
    assert.strictEqual(a.prefixPaddingMs, 200, '200 ms of speech before it counts as the caller talking');
    assert.strictEqual(a.silenceDurationMs, 500, 'a 500 ms pause ends the caller\'s turn');
    assert.strictEqual(setup.realtimeInputConfig.activityHandling, 'START_OF_ACTIVITY_INTERRUPTS');
  });

  await test('an agent the old editor saved (300 ms, HIGH): 400 ms floor, 200 ms speech guard, its HIGH choice kept', async () => {
    const setup = await setupFor({ languageMode: 'en', agentConfig: JSON.stringify({ speechSettings: { responsivenessMs: 300, interruptionSensitivity: 'HIGH' } }) });
    const a = vad(setup);
    assert.strictEqual(a.silenceDurationMs, 400);
    assert.strictEqual(a.prefixPaddingMs, 200);
    assert.strictEqual(a.startOfSpeechSensitivity, 'START_SENSITIVITY_HIGH');
  });

  await test('a chosen longer pause window is kept (up to 1.5 s)', async () => {
    const a = vad(await setupFor({ agentConfig: JSON.stringify({ speechSettings: { responsivenessMs: 900, interruptionSensitivity: 'LOW' } }) }));
    assert.strictEqual(a.silenceDurationMs, 900);
    assert.strictEqual(a.startOfSpeechSensitivity, 'START_SENSITIVITY_LOW');
  });

  await test('every call carries the live-conversation rules (noise, unclear audio, interruptions, pauses)', async () => {
    const text = instruction(await setupFor({ languageMode: 'auto' }));
    assert.ok(text.includes('[LIVE VOICE CONVERSATION]'));
    assert.ok(/Ignore background noise/.test(text));
    assert.ok(/do not guess/.test(text));
    assert.ok(/starts talking while you speak, stop, listen/.test(text));
    assert.ok(/give them a moment to finish/.test(text));
  });

  await test('a fixed language sets the reply language only, never "transcribe in English"', async () => {
    const text = instruction(await setupFor({ languageMode: 'en' }));
    assert.ok(text.includes('[LANGUAGE SECURITY GATES]\nYou must respond strictly in English only.'));
    assert.ok(!/transcribe, and respond|Never transcribe user input/.test(text));
  });
}

main()
  .catch((err) => { console.error(err); total++; })
  .finally(async () => {
    if (uid) {
      await prisma.agent.deleteMany({ where: { userId: uid } }).catch(() => {});
      await prisma.user.delete({ where: { id: uid } }).catch(() => {});
    }
    await prisma.$disconnect();
    console.log(`LIVE CONVERSATION QUALITY: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed`);
    process.exit(passed === total ? 0 : 1);
  });
