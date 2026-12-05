require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Vobiz voice callbacks are accepted with the DOCUMENTED signatures (buyer-journey audit 2026-12-05).
 * Vobiz docs, "Validating callbacks": V3 = base64(HMAC-SHA256(authToken, baseURL + "." + nonce)),
 * V2 = base64(HMAC-SHA256(authToken, baseURL + nonce)); baseURL = the callback URL without its query.
 * For sub-account calls the plain headers use the sub-account token and X-Vobiz-Signature-MA-V2/V3
 * use the parent (main) account token. Production middleware: dist/middleware/vobizWebhook.
 * Run: npm run test:vobiz-callback-signature
 */
const assert = require('assert');
const crypto = require('crypto');
const { env } = require('../dist/config/env');
const { verifyVobizWebhook, clearVobizReplayCacheForTesting } = require('../dist/middleware/vobizWebhook');

const MASTER = 'master_token_for_tests_only';
const SUB = 'sub_account_token_unknown_to_server';
const PUBLIC = 'https://api.claritiy-test.example';
env.VOBIZ_AUTH_TOKEN = MASTER;
env.PUBLIC_URL = PUBLIC;

let total = 0;
let passed = 0;
function test(name, fn) {
  total++;
  try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.log(`  ✗ ${name}\n    ${err && err.message}`); }
}

const v3 = (token, url, nonce) => crypto.createHmac('sha256', token).update(`${url}.${nonce}`).digest('base64');
const v2 = (token, url, nonce) => crypto.createHmac('sha256', token).update(`${url}${nonce}`).digest('base64');

/** An Express-like request as it reaches the app behind Render's proxy (internal http host). */
function call(headers, { path = '/answer', query = '?callId=c1', body = { CallUUID: 'u1', Direction: 'outbound', CallStatus: 'in-progress', Event: 'StartApp' } } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const req = {
    header: (n) => lower[n.toLowerCase()],
    headers: { ...lower, host: 'internal-10-0-0-1:10000' },
    get: (n) => (n.toLowerCase() === 'host' ? 'internal-10-0-0-1:10000' : lower[n.toLowerCase()]),
    protocol: 'http',
    baseUrl: '/api/v2/webhooks/vobiz',
    path,
    originalUrl: `/api/v2/webhooks/vobiz${path}${query}`,
    body,
    ip: '127.0.0.1',
  };
  let status = 200;
  const res = { status: (c) => { status = c; return res; }, json: () => res, send: () => res, type: () => res, set: () => res };
  let nextCalled = false;
  verifyVobizWebhook(req, res, () => { nextCalled = true; });
  return { nextCalled, status };
}

const answerUrl = `${PUBLIC}/api/v2/webhooks/vobiz/answer`;
let n = 0;
const nonce = () => `nonce${Date.now()}${n++}`;

console.log('\n--- VOBIZ CALLBACK SIGNATURE ---');
clearVobizReplayCacheForTesting();

test('main-account call: X-Vobiz-Signature-V3 with the main token is accepted (query string not signed)', () => {
  const k = nonce();
  const r = call({ 'X-Vobiz-Signature-V3': v3(MASTER, answerUrl, k), 'X-Vobiz-Signature-V3-Nonce': k });
  assert.strictEqual(r.nextCalled, true, `status ${r.status}`);
});

test('customer sub-account call: plain V3 (sub token) + X-Vobiz-Signature-MA-V3 (main token) is accepted', () => {
  const k = nonce();
  const r = call({ 'X-Vobiz-Signature-V3': v3(SUB, answerUrl, k), 'X-Vobiz-Signature-V3-Nonce': k, 'X-Vobiz-Signature-MA-V3': v3(MASTER, answerUrl, k) });
  assert.strictEqual(r.nextCalled, true, `status ${r.status}`);
});

test('V2 and MA-V2 headers are accepted too (hangup callback)', () => {
  const k = nonce();
  const url = `${PUBLIC}/api/v2/webhooks/vobiz/hangup`;
  const r = call({ 'X-Vobiz-Signature-V2': v2(SUB, url, k), 'X-Vobiz-Signature-V2-Nonce': k, 'X-Vobiz-Signature-MA-V2': v2(MASTER, url, k) }, { path: '/hangup' });
  assert.strictEqual(r.nextCalled, true, `status ${r.status}`);
});

test('a signature made with a wrong token is refused (401)', () => {
  const k = nonce();
  const r = call({ 'X-Vobiz-Signature-V3': v3('wrong', answerUrl, k), 'X-Vobiz-Signature-V3-Nonce': k, 'X-Vobiz-Signature-MA-V3': v3('wrong', answerUrl, k) });
  assert.strictEqual(r.nextCalled, false);
  assert.strictEqual(r.status, 401);
});

test('a signature for another URL is refused (401)', () => {
  const k = nonce();
  const r = call({ 'X-Vobiz-Signature-MA-V3': v3(MASTER, `${PUBLIC}/api/v2/webhooks/vobiz/status`, k), 'X-Vobiz-Signature-V3-Nonce': k });
  assert.strictEqual(r.nextCalled, false);
});

test('an unsigned callback is refused (fail closed)', () => {
  const r = call({});
  assert.strictEqual(r.nextCalled, false);
  assert.strictEqual(r.status, 401);
});

test('the same signed callback replayed is refused (403)', () => {
  const k = nonce();
  const h = { 'X-Vobiz-Signature-MA-V3': v3(MASTER, answerUrl, k), 'X-Vobiz-Signature-V3-Nonce': k };
  assert.strictEqual(call(h).nextCalled, true);
  const again = call(h);
  assert.strictEqual(again.nextCalled, false);
  assert.strictEqual(again.status, 403);
});

test('a header of the wrong length never throws (missing or short signature)', () => {
  const k = nonce();
  const r = call({ 'X-Vobiz-Signature-V3': 'short', 'X-Vobiz-Signature-V3-Nonce': k });
  assert.strictEqual(r.nextCalled, false);
});

console.log(`VOBIZ CALLBACK SIGNATURE: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed`);
process.exit(passed === total ? 0 : 1);
