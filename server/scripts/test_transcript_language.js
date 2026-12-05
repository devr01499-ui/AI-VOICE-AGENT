require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
process.env.GEMINI_API_KEY = 'test-only-not-a-real-key'; // after the guard; fake socket only, never reaches Google
/**
 * Caller transcript keeps the spoken language (owner report 2026-12-05: "I speak Hindi but the
 * transcript on the desktop test sometimes writes English"). The live setup sent to Google must ask
 * for input transcription with language hints from the agent's language (Gemini Live API
 * AudioTranscriptionConfig.languageCodes) and the agent's boosted keywords as customVocabulary.
 * Production code: GeminiLiveProvider.createSession, the same path as the desktop test and phone calls.
 * Only the Google socket is replaced (it records the setup frame).
 * Run: npm run test:transcript-language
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
const { GeminiLiveProvider } = require('../dist/providers/gemini/GeminiLiveProvider');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.log(`  ✗ ${name}\n    ${err && err.message}`); }
}

let uid;
async function setupFor(agentData, model = 'models/gemini-3.8-live') {
  const agent = await prisma.agent.create({ data: { userId: uid, name: 'Lang', status: 'active', systemPrompt: 'You are a test agent.', ...agentData } });
  sockets.length = 0;
  const provider = new GeminiLiveProvider();
  await provider.createSession(
    { callId: `sandbox-${crypto.randomUUID()}`, agentId: agent.id, userId: uid, model, instructions: 'You are a test agent.', voice: 'Puck', tools: [] },
    { onAudio() {}, onTranscript() {}, onError() {}, onClose() {} },
  );
  const frame = sockets[0] && sockets[0].sent.find((m) => m.setup);
  assert.ok(frame, 'setup frame sent');
  try { await provider.endSession?.(); } catch {}
  return frame.setup;
}

async function main() {
  console.log('\n--- TRANSCRIPT LANGUAGE ---');
  uid = crypto.randomUUID();
  await prisma.user.create({ data: { id: uid, email: `tl-${uid.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Transcript Lang', passwordHash: 'x', accountType: 'developer', callingBalanceMinutes: 100, minutesRemainingSeconds: 6000 } });

  await test('a Hindi agent: the caller transcript is told the audio is Hindi (and English words)', async () => {
    const setup = await setupFor({ languageMode: 'hi' });
    assert.deepStrictEqual(setup.inputAudioTranscription, { languageCodes: ['hi', 'en'] });
    assert.deepStrictEqual(setup.outputAudioTranscription, {});
  });

  await test('an agent on "auto" (the default): Hindi and English hints, never free detection', async () => {
    const setup = await setupFor({});
    assert.deepStrictEqual(setup.inputAudioTranscription.languageCodes, ['hi', 'en']);
  });

  await test('an English agent and a Tamil agent get their own language', async () => {
    assert.deepStrictEqual((await setupFor({ languageMode: 'en' })).inputAudioTranscription.languageCodes, ['en', 'hi']);
    assert.deepStrictEqual((await setupFor({ languageMode: 'ta' })).inputAudioTranscription.languageCodes, ['ta', 'en']);
  });

  await test('the agent\'s boosted keywords bias the transcript (customVocabulary), cleaned and capped', async () => {
    const words = ['Claritiy', ' Lotus Dental ', '', 42, 'Claritiy', 'x'.repeat(200)];
    const setup = await setupFor({ languageMode: 'hi', agentConfig: JSON.stringify({ transcriptionSettings: { boostedKeywords: words } }) });
    assert.deepStrictEqual(setup.inputAudioTranscription.customVocabulary, ['Claritiy', 'Lotus Dental']);
  });

  await test('the fallback model is not sent the new fields (unchanged behaviour)', async () => {
    const setup = await setupFor({ languageMode: 'hi' }, 'models/gemini-2.5-flash-native-audio-preview-12-2025');
    assert.strictEqual(setup.inputAudioTranscription, undefined);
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
    console.log(`TRANSCRIPT LANGUAGE: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed`);
    process.exit(passed === total ? 0 : 1);
  });
