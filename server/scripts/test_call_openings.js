require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Call openings (owner report 2026-12-05: "the openings are not so perfect, outbound and inbound").
 * Production code: dist/utils/greetingUtils resolveGreeting, used by phone calls (AudioStreamHandler)
 * and the desktop test (SandboxStreamHandler).
 *  - the editor's stored placeholder "Hello! Thank you for calling Claritiy Voice." is never spoken
 *  - without typed words the agent opens naturally, in its language, for its direction, with the
 *    business from its own instructions (never the platform's brand)
 *  - words the customer typed for "Agent speaks first" are still said verbatim; the recording notice
 *    is in the agent's language (Hindi) or English
 *  - an explicit "User speaks first" stays on inbound; an agent with no opening at all answers
 * Run: npm run test:call-openings   (GREETING_UTILS=<path> runs it against another build)
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { resolveGreeting } = require(process.env.GREETING_UTILS || '../dist/utils/greetingUtils');

let total = 0;
let passed = 0;
function test(name, fn) {
  total++;
  try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.log(`  ✗ ${name}\n    ${err && err.message}`); }
}

const PLACEHOLDER = 'Hello! Thank you for calling Claritiy Voice.';
// What the agent editor saves for a new agent that keeps the default "User speaks first".
const editorDefault = (extra = {}) => ({
  name: 'COD Order Confirmation',
  languageMode: 'hi',
  agentConfig: JSON.stringify({ greeting: { mode: 'user_first', text: PLACEHOLDER, silenceStart: { enabled: false, seconds: 4 } } }),
  ...extra,
});

console.log('\n--- CALL OPENINGS ---');

test('outbound, editor defaults: the agent opens naturally (never "Thank you for calling Claritiy Voice")', () => {
  const g = resolveGreeting(editorDefault(), 'outbound', false);
  assert.strictEqual(g.mode, 'agent_first');
  assert.strictEqual(g.text, '', 'nothing verbatim');
  assert.ok(g.prompt && !/Claritiy Voice|Thank you for calling/i.test(g.prompt), `prompt: ${g.prompt}`);
  assert.ok(/why you are calling/i.test(g.prompt), 'outbound states the reason for the call');
  assert.ok(/Do not ask how you can help/i.test(g.prompt));
  assert.ok(/Speak in Hindi\./.test(g.prompt), 'in the agent language');
  assert.ok(!g.prompt.includes('COD Order Confirmation'), 'the agent label is not read out as a name');
});

test('inbound, editor defaults: "User speaks first" is respected; the opening, when used, asks how to help', () => {
  const g = resolveGreeting(editorDefault(), 'inbound', false);
  assert.strictEqual(g.mode, 'user_first');
  assert.ok(/ask how you can help/i.test(g.prompt));
  assert.ok(!/Claritiy Voice/i.test(g.prompt));
});

test('an agent with no opening configured answers inbound calls (no dead air) in its language', () => {
  const g = resolveGreeting({ name: 'Front desk', languageMode: 'ta' }, 'inbound', false);
  assert.strictEqual(g.mode, 'agent_first');
  assert.ok(/Speak in Tamil\./.test(g.prompt));
});

test('"auto" language: the agent uses the language its instructions ask for', () => {
  const g = resolveGreeting({ name: 'X', languageMode: 'auto' }, 'outbound', false);
  assert.ok(/language your instructions ask for/i.test(g.prompt));
});

test('words typed for "Agent speaks first" are said verbatim', () => {
  const words = 'Namaste! Main Priya, Lotus Dental se bol rahi hoon.';
  const g = resolveGreeting({ languageMode: 'hi', agentConfig: { greeting: { mode: 'agent_first', text: words } } }, 'outbound', false);
  assert.strictEqual(g.mode, 'agent_first');
  assert.strictEqual(g.text, words);
  assert.ok(g.prompt.includes(`"${words}"`) && /verbatim/i.test(g.prompt));
});

test('the recording notice follows the agent language (Hindi), English otherwise, and is never doubled', () => {
  const hi = resolveGreeting({ languageMode: 'hi', firstMessage: 'Namaste!' }, 'inbound', true);
  assert.ok(hi.text.includes('रिकॉर्ड की जा रही'), hi.text);
  const en = resolveGreeting({ languageMode: 'en', firstMessage: 'Hello there.' }, 'inbound', true);
  assert.ok(en.text.endsWith('Please note this call is recorded for quality and compliance.'), en.text);
  const twice = resolveGreeting({ languageMode: 'en', firstMessage: 'Hi. This call is recorded for quality checks.' }, 'inbound', true);
  assert.strictEqual((twice.text.match(/recorded for quality/gi) || []).length, 1);
  const natural = resolveGreeting({ languageMode: 'hi' }, 'outbound', true);
  assert.ok(/recorded for quality and compliance/i.test(natural.prompt) && /same language/i.test(natural.prompt));
});

test('the old placeholder as a legacy first message is never spoken either', () => {
  const g = resolveGreeting({ languageMode: 'en', firstMessage: PLACEHOLDER }, 'outbound', false);
  assert.strictEqual(g.text, '');
  assert.ok(!/Claritiy Voice/i.test(g.prompt));
});

test('{{name}} / {{company}} in typed words are filled in by the model, never read out', () => {
  const g = resolveGreeting({ languageMode: 'en', agentConfig: { greeting: { mode: 'agent_first', text: 'Hi {{name}}, this is Priya from {{company}}.' } } }, 'outbound', false);
  assert.ok(/Replace each \{\{\.\.\.\}\} placeholder/.test(g.prompt) && /Never say the braces/.test(g.prompt));
  // Recruiter test call opened with "Am I speaking with the candidate?" (no name known).
  assert.ok(/never put a role word such as "the candidate"/.test(g.prompt));
  const plain = resolveGreeting({ languageMode: 'en', firstMessage: 'Hello there.' }, 'outbound', false);
  assert.ok(!/placeholder/i.test(plain.prompt));
});

test('phone calls and the desktop test both send this opening', () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');
  assert.strictEqual((src('websockets/AudioStreamHandler.ts').match(/triggerGreeting\(callId, sessionId, resolved\.prompt\)/g) || []).length, 2);
  const sandbox = src('websockets/SandboxStreamHandler.ts');
  assert.ok(sandbox.includes('resolveGreeting(agent') && sandbox.includes('triggerGreeting(result.sessionId, opening.prompt)'));
  assert.ok(!/businessName: 'Claritiy Voice'/.test(sandbox));
});

console.log(`CALL OPENINGS: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed`);
process.exit(passed === total ? 0 : 1);
