require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Bring your own carrier: Plivo (owner 2026-12-18, "add Plivo as well").
 * Production code end to end: the real /api/v2/carrier-connections routes, the per-connection Plivo
 * webhook check and scope check, PlivoService with the customer's own keys, the carrier hang-up path,
 * the health job. Fake: sign-in (Supabase) and Plivo itself, a local HTTP server that speaks the
 * documented Plivo API (Basic auth; Account, Number, Application and Call resources as in
 * plivo.com/docs, read 2026-12-18; numbers listed without "+", limit at most 20, application as a URI).
 *
 *  P1  a malformed Plivo Auth ID is refused before the carrier is called
 *  P2  keys Plivo refuses (401): plain message without the carrier name, nothing stored
 *  P3  good keys: connected as plivo, balance in USD, token never returned, our application created
 *      on THEIR account with this connection's own /webhooks/plivo/c/<id>/ URLs
 *  P4  one live carrier connection per workspace: a second carrier is refused until disconnect
 *  P5  numbers listed across pages (limit 20), in +E.164
 *  P6  linking: ownership proof; linked as plivo/byoc and attached to our app (POST /Number/<n>/ app_id)
 *  P7  webhooks: V3 with this connection's token only (sorted POST params), no replay, unsigned
 *      refused, another account's token refused, own numbers and calls only
 *  P8  outbound calls and hang-ups use the customer's own keys and never our main account
 *  P9  health job: low balance (USD) warned; a number gone from the account is taken out of service;
 *      refused keys mark the connection invalid
 *  P10 disconnect: number detached, our application deleted, token wiped
 * Run: npm run test:byoc   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const express = require('express');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}
const uid = () => crypto.randomUUID();
const rnd8 = () => String(Math.floor(Math.random() * 1e8)).padStart(8, '0');

// ─── Fake Plivo (documented API) ─────────────────────────────────────────────
const accounts = new Map(); // authId -> { token, credits, numbers: [{ number, application, voice_enabled, region }], apps: [], calls: [] }
const carrierLog = [];
function fakeAccount(authId, token, numbers) {
  accounts.set(authId, {
    token, credits: '25.50', apps: [], calls: [],
    numbers: numbers.map((e164) => ({ number: e164.replace(/\D/g, ''), application: null, voice_enabled: true, region: 'Mumbai, INDIA' })),
  });
}
function startFakePlivo() {
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};
    const url = new URL(req.url, 'http://x');
    const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(data === undefined ? '' : JSON.stringify(data)); };
    const m = url.pathname.match(/^\/v1\/Account\/([^/]+)\/(.*)$/);
    const basic = String(req.headers.authorization || '').replace(/^Basic /, '');
    const [user, pass] = Buffer.from(basic, 'base64').toString().split(':');
    carrierLog.push({ method: req.method, path: url.pathname, query: url.search, body, user });
    if (!m) return send(404, { error: 'not found' });
    const id = decodeURIComponent(m[1]);
    const acct = accounts.get(id);
    if (!acct || user !== id || pass !== acct.token) return send(401, { api_id: uid(), error: 'Authentication credentials invalid' });
    const rest = `/${m[2]}`;
    const appUri = (appId) => `/v1/Account/${id}/Application/${appId}/`;
    if (req.method === 'GET' && rest === '/') return send(200, { api_id: uid(), account_type: 'standard', auth_id: id, billing_mode: 'prepaid', auto_recharge: false, cash_credits: acct.credits, name: 'Customer' });
    if (req.method === 'GET' && rest === '/Number/') {
      const limit = Number(url.searchParams.get('limit') || 20);
      if (limit > 20) return send(400, { error: 'limit cannot exceed 20' });
      const offset = Number(url.searchParams.get('offset') || 0);
      const prefix = url.searchParams.get('number_startswith');
      const all = acct.numbers.filter((n) => !prefix || n.number.startsWith(prefix));
      const objects = all.slice(offset, offset + limit).map((n) => ({ ...n, resource_uri: `/v1/Account/${id}/Number/${n.number}/` }));
      return send(200, { api_id: uid(), meta: { limit, offset, total_count: all.length, next: offset + limit < all.length ? 'more' : null, previous: null }, objects });
    }
    let a = rest.match(/^\/Number\/(\d+)\/$/);
    if (a && req.method === 'POST') {
      const n = acct.numbers.find((x) => x.number === a[1]);
      if (!n) return send(404, { error: 'not found' });
      if (body.app_id === '') { n.application = null; return send(202, { api_id: uid(), message: 'changed' }); }
      if (!acct.apps.some((x) => x.app_id === body.app_id)) return send(404, { error: 'application not found' });
      n.application = appUri(body.app_id);
      return send(202, { api_id: uid(), message: 'changed' });
    }
    if (rest === '/Application/' && req.method === 'GET') {
      const prefix = url.searchParams.get('app_name') || '';
      const objects = acct.apps.filter((x) => x.app_name.startsWith(prefix));
      return send(200, { api_id: uid(), meta: { limit: 20, offset: 0, total_count: objects.length, next: null }, objects });
    }
    if (rest === '/Application/' && req.method === 'POST') {
      if (!/^[A-Za-z0-9_-]+$/.test(body.app_name || '') || !body.answer_url) return send(400, { error: 'invalid' });
      const app = { app_id: String(Date.now()) + Math.floor(Math.random() * 1000), app_name: body.app_name, answer_url: body.answer_url, hangup_url: body.hangup_url, answer_method: body.answer_method };
      acct.apps.push(app);
      return send(201, { api_id: uid(), app_id: app.app_id, message: 'created' });
    }
    a = rest.match(/^\/Application\/([^/]+)\/$/);
    if (a) {
      const app = acct.apps.find((x) => x.app_id === a[1]);
      if (!app) return send(404, { error: 'not found' });
      if (req.method === 'POST') { Object.assign(app, { answer_url: body.answer_url || app.answer_url, hangup_url: body.hangup_url || app.hangup_url }); return send(202, { message: 'changed' }); }
      if (req.method === 'DELETE') { acct.apps = acct.apps.filter((x) => x !== app); res.writeHead(204); return res.end(); }
    }
    if (rest === '/Call/' && req.method === 'POST') {
      const requestUuid = uid();
      acct.calls.push({ requestUuid, ...body });
      return send(201, { api_id: uid(), message: 'call fired', request_uuid: requestUuid });
    }
    a = rest.match(/^\/Call\/([^/]+)\/$/);
    if (a && req.method === 'DELETE') { res.writeHead(204); return res.end(); }
    return send(404, { error: 'not found' });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

const PUBLIC_URL = 'https://api.byoc-test.claritiy.example';
// Plivo V3 as documented: URL + "." + sorted POST params (name+value) + "." + nonce
const v3 = (token, url, params, nonce) => {
  const p = Object.keys(params).sort().map((k) => `${k}${params[k]}`).join('');
  return crypto.createHmac('sha256', token).update(`${url}.${p}.${nonce}`).digest('base64');
};

async function main() {
  console.log('\n--- BRING YOUR OWN CARRIER (PLIVO) ---');
  const carrier = await startFakePlivo();
  process.env.PLIVO_API_BASE = `http://127.0.0.1:${carrier.address().port}/v1`;
  process.env.PUBLIC_URL = PUBLIC_URL;

  const { prisma } = require('../dist/lib/prisma');
  const { supabaseClient } = require('../dist/utils/supabase');
  const { clearPaidPlanCacheForTests } = require('../dist/middleware/planValidation');
  const { errorHandler } = require('../dist/utils/errorHandler');
  const { PlatformConfigService } = require('../dist/services/PlatformConfigService');
  const { CarrierConnectionService } = require('../dist/services/byoc/CarrierConnectionService');
  const { verifyConnectionPlivoWebhook } = require('../dist/middleware/plivoWebhook');
  const { enforceByocWebhookScope } = require('../dist/middleware/byocWebhookScope');
  const { checkConnection } = require('../dist/services/byoc/ByocHealthJob');
  const { PlivoService } = require('../dist/core/telephony/PlivoService');
  const { hangupCarrierLeg, _resetCarrierHangupStateForTests } = require('../dist/core/telephony/carrierHangup');
  PlatformConfigService.resetForTests();

  const createdUsers = [];
  const emails = new Map();
  const origGetUser = supabaseClient.auth.getUser;
  supabaseClient.auth.getUser = async (token) => {
    if (!emails.has(token)) return { data: { user: null }, error: { message: 'invalid' } };
    const now = new Date().toISOString();
    return { data: { user: { id: token, email: emails.get(token), email_confirmed_at: now, user_metadata: { email_confirmed_at: now } } }, error: null };
  };
  const paidUser = async () => {
    const id = uid();
    createdUsers.push(id);
    const email = `byoc-plivo-${id.slice(0, 8)}@claritiy-test.co.in`;
    await prisma.user.create({ data: { id, email, fullName: 'BYOC Plivo Case', passwordHash: 'x', accountType: 'growth', accountStatus: 'active', callingBalanceMinutes: 100, minutesRemainingSeconds: 6000, planExpiresAt: new Date(Date.now() + 20 * 86400000) } });
    emails.set(id, email);
    return id;
  };

  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use('/api/v2/carrier-connections', require('../dist/routes/carrierConnections').default);
  const hookHandler = (req, res) => res.status(200).type('application/xml').send('<Response><Speak>ok</Speak></Response>');
  app.post('/api/v2/webhooks/plivo/c/:connectionId/answer', verifyConnectionPlivoWebhook, enforceByocWebhookScope, hookHandler);
  app.post('/api/v2/webhooks/plivo/c/:connectionId/hangup', verifyConnectionPlivoWebhook, enforceByocWebhookScope, hookHandler);
  app.use(errorHandler);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (u, method, path, body) => {
    clearPaidPlanCacheForTests();
    const r = await fetch(`${base}/api/v2/carrier-connections${path}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u}` }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    return { status: r.status, text, body: text ? JSON.parse(text) : null };
  };
  const hook = async (connectionId, kind, token, form, { nonce = uid(), query = '' } = {}) => {
    const path = `/api/v2/webhooks/plivo/c/${connectionId}/${kind}${query}`;
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
    if (token) { headers['X-Plivo-Signature-V3'] = v3(token, `${PUBLIC_URL}${path}`, form, nonce); headers['X-Plivo-Signature-V3-Nonce'] = nonce; }
    const r = await fetch(`${base}${path}`, { method: 'POST', headers, body: new URLSearchParams(form).toString() });
    return { status: r.status, text: await r.text() };
  };
  const errCode = (b) => b?.error?.code || b?.code;

  const A = await paidUser();
  const B = await paidUser();
  const AUTH_A = 'MA' + crypto.randomBytes(9).toString('hex').toUpperCase();
  const TOKEN_A = crypto.randomBytes(20).toString('hex');
  const AUTH_B = 'SA' + crypto.randomBytes(9).toString('hex').toUpperCase();
  const TOKEN_B = crypto.randomBytes(20).toString('hex');
  const NUMS_A = Array.from({ length: 22 }, (_, i) => `+9122${String(i).padStart(2, '0')}${rnd8().slice(0, 6)}`);
  const NUM_A1 = NUMS_A[21]; // on the second page
  const NUM_B1 = `+9180${rnd8()}`;
  fakeAccount(AUTH_A, TOKEN_A, NUMS_A);
  fakeAccount(AUTH_B, TOKEN_B, [NUM_B1]);
  const agentA = await prisma.agent.create({ data: { userId: A, name: 'A agent', systemPrompt: 'x' } });
  const agentB = await prisma.agent.create({ data: { userId: B, name: 'B agent', systemPrompt: 'x' } });
  let connA; let connB;

  try {
    await test('P1 a malformed Plivo Auth ID is refused before the carrier is called', async () => {
      const before = carrierLog.length;
      const r = await api(A, 'POST', '/', { provider: 'plivo', authId: 'MA_SHORT1', authToken: TOKEN_A });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(errCode(r.body), 'INVALID_AUTH_ID');
      assert.strictEqual(carrierLog.length, before, 'no carrier request');
      const bad = await api(A, 'POST', '/', { provider: 'twilio', authId: AUTH_A, authToken: TOKEN_A });
      assert.strictEqual(errCode(bad.body), 'INVALID_CARRIER');
    });

    await test('P2 keys Plivo refuses: plain message, nothing stored', async () => {
      const r = await api(A, 'POST', '/', { provider: 'plivo', authId: AUTH_A, authToken: 'wrong' + TOKEN_A.slice(5) });
      assert.strictEqual(r.status, 400, r.text);
      assert.strictEqual(errCode(r.body), 'INVALID_CARRIER_KEYS');
      assert.ok(!/plivo/i.test(r.text), 'no carrier name in the error');
      assert.strictEqual(await prisma.carrierConnection.count({ where: { userId: A } }), 0);
    });

    await test('P3 good keys: connected as plivo, USD balance, token hidden, our app with per-connection URLs', async () => {
      const r = await api(A, 'POST', '/', { provider: 'plivo', authId: AUTH_A, authToken: TOKEN_A });
      assert.strictEqual(r.status, 201, r.text);
      assert.ok(!r.text.includes(TOKEN_A));
      connA = r.body.data.connection;
      assert.strictEqual(connA.provider, 'plivo');
      assert.strictEqual(connA.status, 'active');
      assert.strictEqual(connA.balance, 25.5);
      assert.strictEqual(connA.balanceCurrency, 'USD');
      const row = await prisma.carrierConnection.findFirst({ where: { userId: A } });
      assert.ok(row.authTokenEnc && !row.authTokenEnc.includes(TOKEN_A));
      const apps = accounts.get(AUTH_A).apps;
      assert.strictEqual(apps.length, 1);
      assert.strictEqual(apps[0].app_id, row.applicationId);
      assert.strictEqual(apps[0].answer_url, `${PUBLIC_URL}/api/v2/webhooks/plivo/c/${row.id}/answer`);
      assert.strictEqual(apps[0].hangup_url, `${PUBLIC_URL}/api/v2/webhooks/plivo/c/${row.id}/hangup`);
      assert.strictEqual(apps[0].answer_method, 'POST');
      const ok = await api(B, 'POST', '/', { provider: 'plivo', authId: AUTH_B, authToken: TOKEN_B });
      assert.strictEqual(ok.status, 201, ok.text);
      connB = ok.body.data.connection;
    });

    await test('P4 one live carrier connection per workspace: another carrier is refused until disconnect', async () => {
      const before = carrierLog.length;
      const r = await api(A, 'POST', '/', { provider: 'vobiz', authId: 'MA_OTHERACCT1', authToken: 'tok_other_123456' });
      assert.strictEqual(r.status, 409, r.text);
      assert.strictEqual(errCode(r.body), 'ALREADY_CONNECTED');
      assert.strictEqual(carrierLog.length, before, 'refused before any carrier request');
      const same = await api(B, 'POST', '/', { provider: 'plivo', authId: AUTH_A, authToken: TOKEN_A });
      assert.strictEqual(errCode(same.body), 'ALREADY_CONNECTED', 'B already has a live connection');
    });

    await test('P5 numbers listed across pages, in +E.164', async () => {
      const r = await api(A, 'GET', '/numbers');
      assert.strictEqual(r.status, 200, r.text);
      const list = r.body.data.numbers.map((n) => n.phoneNumber).sort();
      assert.deepStrictEqual(list, [...NUMS_A].sort());
      assert.ok(r.body.data.numbers.every((n) => n.usable && !n.linked));
      assert.ok(carrierLog.some((c) => c.path.endsWith('/Number/') && /offset=20/.test(c.query)), 'second page read');
    });

    await test('P6 linking: ownership proof, linked as plivo/byoc, attached to our application', async () => {
      const notMine = await api(A, 'POST', '/numbers', { phoneNumber: NUM_B1 });
      assert.strictEqual(errCode(notMine.body), 'NUMBER_NOT_ON_ACCOUNT');
      const r = await api(A, 'POST', '/numbers', { phoneNumber: NUM_A1, agentId: agentA.id });
      assert.strictEqual(r.status, 201, r.text);
      assert.strictEqual(r.body.data.inboundReady, true);
      const row = await prisma.phoneNumber.findFirst({ where: { phoneNumber: NUM_A1 } });
      assert.strictEqual(row.telephonyProvider, 'plivo');
      assert.strictEqual(row.source, 'byoc');
      assert.strictEqual(row.connectionId, connA.id);
      assert.strictEqual(row.vobizNumberId, null);
      const appId = (await prisma.carrierConnection.findFirst({ where: { id: connA.id } })).applicationId;
      const carrierNum = accounts.get(AUTH_A).numbers.find((n) => `+${n.number}` === NUM_A1);
      assert.strictEqual(carrierNum.application, `/v1/Account/${AUTH_A}/Application/${appId}/`);
      const listed = (await api(A, 'GET', '/numbers')).body.data.numbers.find((n) => n.phoneNumber === NUM_A1);
      assert.strictEqual(listed.inboundReady, true, 'application URI read back as our app');
      const b1 = await api(B, 'POST', '/numbers', { phoneNumber: NUM_B1, agentId: agentB.id });
      assert.strictEqual(b1.status, 201, b1.text);
    });

    await test('P7 webhooks: this connection\'s token only, no replay, own numbers and calls only', async () => {
      const inbound = { Direction: 'inbound', From: '919800000001', To: NUM_A1.slice(1), CallUUID: uid(), CallStatus: 'ringing' };
      const ok = await hook(connA.id, 'answer', TOKEN_A, inbound, { nonce: `p-ok-${uid()}` });
      assert.strictEqual(ok.status, 200, ok.text);
      const n = `p-replay-${uid()}`;
      assert.strictEqual((await hook(connA.id, 'answer', TOKEN_A, inbound, { nonce: n })).status, 200);
      assert.strictEqual((await hook(connA.id, 'answer', TOKEN_A, inbound, { nonce: n })).status, 403, 'replay refused');
      assert.strictEqual((await hook(connA.id, 'answer', null, inbound)).status, 401, 'unsigned refused');
      assert.strictEqual((await hook(connA.id, 'answer', TOKEN_B, inbound)).status, 401, 'another account\'s token refused');
      if (process.env.PLIVO_AUTH_TOKEN) {
        assert.strictEqual((await hook(connA.id, 'answer', process.env.PLIVO_AUTH_TOKEN, inbound)).status, 401, 'our main token refused');
      }
      const tampered = await (async () => {
        const nonce = uid();
        const path = `/api/v2/webhooks/plivo/c/${connA.id}/answer`;
        const sig = v3(TOKEN_A, `${PUBLIC_URL}${path}`, inbound, nonce);
        const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Plivo-Signature-V3': sig, 'X-Plivo-Signature-V3-Nonce': nonce }, body: new URLSearchParams({ ...inbound, From: '919999999999' }).toString() });
        return r.status;
      })();
      assert.strictEqual(tampered, 401, 'a changed POST field breaks the signature');
      assert.strictEqual((await hook(connA.id, 'answer', TOKEN_A, { ...inbound, To: NUM_B1.slice(1) })).status, 403, 'number of another connection refused');
      assert.strictEqual((await hook(connB.id, 'answer', TOKEN_A, inbound)).status, 401, 'A cannot sign on B\'s path');
      const callB = await prisma.call.create({ data: { userId: B, agentId: agentB.id, recipientPhoneNumber: '+919811100001', status: 'ringing' } });
      assert.strictEqual((await hook(connA.id, 'hangup', TOKEN_A, { CallUUID: uid() }, { query: `?callId=${callB.id}` })).status, 403, 'another workspace\'s call refused');
      assert.strictEqual((await hook(connB.id, 'hangup', TOKEN_B, { CallUUID: uid() }, { query: `?callId=${callB.id}` })).status, 200, 'own call accepted');
      const callB2 = await prisma.call.create({ data: { userId: B, agentId: agentB.id, recipientPhoneNumber: '+919811100002', status: 'ringing', telemetryId: uid() } });
      assert.strictEqual((await hook(connA.id, 'hangup', TOKEN_A, { CallUUID: uid(), ALegUUID: callB2.telemetryId })).status, 403, 'another workspace\'s call named by ALegUUID refused');
    });

    await test('P8 outbound calls and hang-ups use the customer\'s own keys, never our main account', async () => {
      const own = await CarrierConnectionService.credentialsForConnection(connA.id);
      assert.strictEqual(own.provider, 'plivo');
      const before = carrierLog.length;
      const r = await new PlivoService().initiateCall({
        to: '+919811122233', from: NUM_A1, answerUrl: `${PUBLIC_URL}/api/v2/webhooks/plivo/c/${connA.id}/answer?callId=x`, ownCredentials: { authId: own.authId, authToken: own.authToken },
      });
      assert.ok(r.requestUuid);
      const sent = carrierLog.slice(before);
      assert.strictEqual(sent.length, 1);
      assert.strictEqual(sent[0].path, `/v1/Account/${AUTH_A}/Call/`);
      assert.strictEqual(sent[0].user, AUTH_A);
      const call = await prisma.call.create({ data: { userId: A, agentId: agentA.id, recipientPhoneNumber: '+919811122233', fromPhoneNumber: NUM_A1, callDirection: 'outbound', status: 'in-progress', telemetryId: uid() } });
      _resetCarrierHangupStateForTests();
      const mark = carrierLog.length;
      const out = await hangupCarrierLeg(call.id, { attempts: 1 });
      assert.strictEqual(out, 'hung_up');
      const hang = carrierLog.slice(mark).filter((c) => c.method === 'DELETE');
      assert.ok(hang.length >= 1 && hang.every((c) => c.path === `/v1/Account/${AUTH_A}/Call/${call.telemetryId}/` && c.user === AUTH_A), JSON.stringify(hang));
    });

    await test('P9 health job: low USD balance warned; a number gone from the account goes out of service; refused keys invalid', async () => {
      accounts.get(AUTH_A).credits = '1.20';
      const first = await checkConnection(connA.id);
      assert.strictEqual(first.lowBalance, 1);
      const alert = await prisma.systemAlert.findFirst({ where: { userId: A, type: 'CARRIER_BALANCE_LOW' } });
      assert.ok(/USD 1\.20/.test(alert.message), alert.message);
      assert.ok(!/plivo/i.test(alert.message));
      accounts.get(AUTH_B).numbers = [];
      const gone = await checkConnection(connB.id);
      assert.strictEqual(gone.removed, 1);
      assert.strictEqual((await prisma.phoneNumber.findFirst({ where: { phoneNumber: NUM_B1 } })).status, 'disconnected');
      accounts.get(AUTH_B).token = 'rotated' + TOKEN_B.slice(7);
      const bad = await checkConnection(connB.id);
      assert.strictEqual(bad.invalid, 1);
      assert.strictEqual(await CarrierConnectionService.getActiveCredentials(B, 'plivo'), null);
    });

    await test('P10 disconnect: number detached, our application deleted, token wiped', async () => {
      const r = await api(A, 'DELETE', '/');
      assert.strictEqual(r.status, 200, r.text);
      assert.strictEqual(accounts.get(AUTH_A).apps.length, 0);
      assert.ok(accounts.get(AUTH_A).numbers.every((n) => !n.application), 'detached (app_id "")');
      const row = await prisma.carrierConnection.findFirst({ where: { id: connA.id } });
      assert.strictEqual(row.status, 'revoked');
      assert.strictEqual(row.authTokenEnc, '');
      assert.strictEqual((await prisma.phoneNumber.findFirst({ where: { phoneNumber: NUM_A1 } })).status, 'disconnected');
      assert.strictEqual(await CarrierConnectionService.credentialsForConnection(connA.id), null);
    });
  } finally {
    supabaseClient.auth.getUser = origGetUser;
    for (const id of createdUsers) {
      await prisma.systemAlert.deleteMany({ where: { userId: id } }).catch(() => {});
      await prisma.call.deleteMany({ where: { userId: id } }).catch(() => {});
      await prisma.phoneNumber.deleteMany({ where: { userId: id } }).catch(() => {});
      await prisma.carrierConnection.deleteMany({ where: { userId: id } }).catch(() => {});
      await prisma.agent.deleteMany({ where: { userId: id } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id } }).catch(() => {});
    }
    server.close();
    carrier.close();
    await prisma.$disconnect().catch(() => {});
  }
  console.log(`\n${passed}/${total} passed`);
  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
