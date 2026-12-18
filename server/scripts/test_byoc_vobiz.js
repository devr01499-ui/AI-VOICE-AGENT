require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Bring your own carrier, Vobiz first (owner 2026-12-18, docs/BYOC_VOBIZ_ARCHITECTURE.md).
 * Production code end to end: the real /api/v2/carrier-connections routes, the per-connection
 * webhook middlewares, the credential resolver, the release/lifecycle guards, the health job and
 * the managed-flow switch. Only two things are fake: sign-in (Supabase) and the carrier itself, a
 * local HTTP server that speaks the documented Vobiz API (paths, fields and status codes as in
 * vobiz.ai/docs, read 2026-12-18).
 *
 *  C1  bad Auth ID format is refused before the carrier is called
 *  C2  keys the carrier refuses (401): plain message, nothing stored
 *  C3  good keys: 201, token never returned, stored encrypted, our application created on THEIR
 *      account with this connection's own webhook URLs
 *  C4  the same carrier account cannot be connected by a second workspace
 *  C5  numbers listed from the carrier account
 *  C6  linking: a number not on the account is refused (ownership proof); another workspace's agent
 *      is refused; a real one is linked (source byoc, carrier-verified) and attached to our app
 *  C7  one number per account
 *  C8  webhooks: own token accepted; main token, another customer's token, a replay, a number of
 *      another connection and another workspace's call are all refused (fail-closed)
 *  C9  calls use the customer's own keys (VobizProvider credential resolver)
 *  C10 a customer's number is never released at the carrier (release + lifecycle guards)
 *  C11 health job: low balance warned once a day; refused keys mark the connection invalid
 *  C12 disconnect: numbers detached, our application deleted, token wiped, numbers out of service
 *  C13 managed numbers & KYC switch: off by default -> purchase/claim/KYC refused with a pointer
 *  C14 inbound gate: a number whose connection is not active is refused politely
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

// ─── Fake carrier (documented Vobiz API) ─────────────────────────────────────
const accounts = new Map(); // authId -> { token, balance, threshold, numbers: [], apps: [] }
const carrierLog = [];
function fakeAccount(authId, token, numbers) {
  accounts.set(authId, {
    token, balance: 1500, threshold: 100,
    numbers: numbers.map((e164, i) => ({ id: uid(), e164, status: 'active', voice_enabled: true, application_id: null, region: 'Delhi', country: 'IN', account_id: authId, _i: i })),
    apps: [],
  });
}
function startFakeCarrier() {
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};
    const url = new URL(req.url, 'http://x');
    carrierLog.push({ method: req.method, path: url.pathname, body });
    const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(data === undefined ? '' : JSON.stringify(data)); };
    const m = url.pathname.match(/^\/api\/v1\/Account\/([^/]+)(\/.*)$/);
    if (!m) return send(404, { error: 'not found' });
    const acct = accounts.get(decodeURIComponent(m[1]));
    if (!acct || req.headers['x-auth-id'] !== decodeURIComponent(m[1]) || req.headers['x-auth-token'] !== acct.token) return send(401, { error: 'invalid credentials' });
    const rest = m[2];
    if (req.method === 'GET' && rest === '/balance/INR') return send(200, { account_id: m[1], currency: 'INR', balance: acct.balance, available_balance: acct.balance, low_balance_threshold: acct.threshold });
    if (req.method === 'GET' && rest === '/numbers') {
      const search = url.searchParams.get('search');
      const items = acct.numbers.filter((n) => !search || n.e164 === search).map(({ _i, ...n }) => n);
      return send(200, { items, page: 1, per_page: 100, total: items.length });
    }
    if (rest === '/Application/' && req.method === 'GET') return send(200, { meta: { limit: 100, offset: 0, total_count: acct.apps.length, next: null }, objects: acct.apps });
    if (rest === '/Application/' && req.method === 'POST') {
      if (!/^[A-Za-z0-9_-]+$/.test(body.app_name || '') || !body.answer_url || !body.answer_method) return send(400, { error: 'invalid request parameters' });
      const app = { app_id: String(Date.now()) + Math.floor(Math.random() * 1000), app_name: body.app_name, answer_url: body.answer_url, hangup_url: body.hangup_url };
      acct.apps.push(app);
      return send(201, { api_id: uid(), app_id: app.app_id, message: 'created' });
    }
    let a = rest.match(/^\/Application\/([^/]+)\/$/);
    if (a) {
      const app = acct.apps.find((x) => x.app_id === a[1]);
      if (!app) return send(404, { error: 'not found' });
      if (req.method === 'POST') { Object.assign(app, { answer_url: body.answer_url || app.answer_url, hangup_url: body.hangup_url || app.hangup_url }); return send(200, { message: 'changed' }); }
      if (req.method === 'DELETE') {
        if (acct.numbers.some((n) => n.application_id === app.app_id)) return send(409, { error: 'numbers attached' });
        acct.apps = acct.apps.filter((x) => x !== app); res.writeHead(204); return res.end();
      }
    }
    a = rest.match(/^\/numbers\/([^/]+)\/application$/);
    if (a) {
      const n = acct.numbers.find((x) => x.e164 === decodeURIComponent(a[1]));
      if (!n) return send(404, { error: 'number not found' });
      if (req.method === 'POST') {
        if (!acct.apps.some((x) => x.app_id === body.application_id)) return send(404, { error: 'app not found' });
        n.application_id = body.application_id; return send(200, { message: 'Number attached to application', number: n.e164 });
      }
      if (req.method === 'DELETE') { n.application_id = null; return send(200, { message: 'Number detached from application', number: n.e164 }); }
    }
    return send(404, { error: 'not found' });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

const PUBLIC_URL = 'https://api.byoc-test.claritiy.example';
const v3 = (token, url, nonce) => crypto.createHmac('sha256', token).update(`${url}.${nonce}`).digest('base64');

async function main() {
  console.log('\n--- BRING YOUR OWN CARRIER (VOBIZ) ---');
  const carrier = await startFakeCarrier();
  process.env.VOBIZ_API_URL = `http://127.0.0.1:${carrier.address().port}`;
  process.env.PUBLIC_URL = PUBLIC_URL;

  const { prisma } = require('../dist/lib/prisma');
  const { supabaseClient } = require('../dist/utils/supabase');
  const { clearPaidPlanCacheForTests } = require('../dist/middleware/planValidation');
  const { errorHandler } = require('../dist/utils/errorHandler');
  const { PlatformConfigService } = require('../dist/services/PlatformConfigService');
  const { CarrierConnectionService, connectionWebhookUrls } = require('../dist/services/byoc/CarrierConnectionService');
  const { verifyConnectionVobizWebhook, clearVobizReplayCacheForTesting } = require('../dist/middleware/vobizWebhook');
  const { enforceByocWebhookScope } = require('../dist/middleware/byocWebhookScope');
  const { releaseCarrierNumber } = require('../dist/services/CarrierNumberReleaseService');
  const { UsageSyncService } = require('../dist/services/UsageSyncService');
  const { checkConnection } = require('../dist/services/byoc/ByocHealthJob');
  const { requireManagedNumbers } = require('../dist/middleware/managedNumbers');
  const { InboundCallService } = require('../dist/services/InboundCallService');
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
    const email = `byoc-${id.slice(0, 8)}@claritiy-test.co.in`;
    await prisma.user.create({ data: { id, email, fullName: 'BYOC Case', passwordHash: 'x', accountType: 'growth', accountStatus: 'active', callingBalanceMinutes: 100, minutesRemainingSeconds: 6000, planExpiresAt: new Date(Date.now() + 20 * 86400000) } });
    emails.set(id, email);
    return id;
  };

  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use('/api/v2/carrier-connections', require('../dist/routes/carrierConnections').default);
  const hookHandler = (req, res) => res.status(200).type('application/xml').send('<Response><Speak>ok</Speak></Response>');
  app.post('/api/v2/webhooks/vobiz/c/:connectionId/answer', verifyConnectionVobizWebhook, enforceByocWebhookScope, hookHandler);
  app.post('/api/v2/webhooks/vobiz/c/:connectionId/hangup', verifyConnectionVobizWebhook, enforceByocWebhookScope, hookHandler);
  app.get('/managed-only', requireManagedNumbers, (_req, res) => res.json({ success: true }));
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
    const path = `/api/v2/webhooks/vobiz/c/${connectionId}/${kind}`;
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
    if (token) { headers['X-Vobiz-Signature-V3'] = v3(token, `${PUBLIC_URL}${path}`, nonce); headers['X-Vobiz-Signature-V3-Nonce'] = nonce; }
    const r = await fetch(`${base}${path}${query}`, { method: 'POST', headers, body: new URLSearchParams(form).toString() });
    return { status: r.status, text: await r.text() };
  };
  const errCode = (b) => b?.error?.code || b?.code;

  const A = await paidUser();
  const B = await paidUser();
  const AUTH_A = 'MA_BYOCA' + crypto.randomBytes(3).toString('hex').toUpperCase();
  const TOKEN_A = 'tokA_' + crypto.randomBytes(12).toString('hex');
  const AUTH_B = 'SA_BYOCB' + crypto.randomBytes(3).toString('hex').toUpperCase();
  const TOKEN_B = 'tokB_' + crypto.randomBytes(12).toString('hex');
  const NUM_A1 = `+9180${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  const NUM_A2 = `+9122${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  const NUM_B1 = `+9140${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  fakeAccount(AUTH_A, TOKEN_A, [NUM_A1, NUM_A2]);
  fakeAccount(AUTH_B, TOKEN_B, [NUM_B1]);
  const agentA = await prisma.agent.create({ data: { userId: A, name: 'A agent', systemPrompt: 'x' } });
  const agentB = await prisma.agent.create({ data: { userId: B, name: 'B agent', systemPrompt: 'x' } });
  let connA; let connB;

  try {
    await test('C1 a malformed Auth ID is refused before the carrier is called', async () => {
      const before = carrierLog.length;
      const r = await api(A, 'POST', '/', { authId: 'not an id', authToken: TOKEN_A });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(errCode(r.body), 'INVALID_AUTH_ID');
      assert.strictEqual(carrierLog.length, before, 'no carrier request');
    });

    await test('C2 keys the carrier refuses: plain message, nothing stored', async () => {
      const r = await api(A, 'POST', '/', { authId: AUTH_A, authToken: 'wrong_token_123456' });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(errCode(r.body), 'INVALID_CARRIER_KEYS');
      assert.ok(!/vobiz/i.test(r.text), 'no carrier name in the error');
      assert.strictEqual(await prisma.carrierConnection.count({ where: { userId: A } }), 0);
    });

    await test('C3 good keys: connected, token never returned, encrypted, our app on their account with per-connection URLs', async () => {
      const r = await api(A, 'POST', '/', { authId: AUTH_A, authToken: TOKEN_A });
      assert.strictEqual(r.status, 201, r.text);
      assert.ok(!r.text.includes(TOKEN_A), 'token not in the response');
      connA = r.body.data.connection;
      assert.strictEqual(connA.status, 'active');
      assert.strictEqual(connA.tokenLast4, TOKEN_A.slice(-4));
      assert.ok(!connA.authIdMasked.includes(AUTH_A.slice(3, -3)), 'auth id masked');
      const row = await prisma.carrierConnection.findFirst({ where: { userId: A } });
      assert.ok(row.authTokenEnc && !row.authTokenEnc.includes(TOKEN_A), 'stored encrypted');
      const apps = accounts.get(AUTH_A).apps;
      assert.strictEqual(apps.length, 1);
      assert.strictEqual(apps[0].app_id, row.applicationId);
      assert.strictEqual(apps[0].answer_url, `${PUBLIC_URL}/api/v2/webhooks/vobiz/c/${row.id}/answer`);
      assert.strictEqual(apps[0].hangup_url, `${PUBLIC_URL}/api/v2/webhooks/vobiz/c/${row.id}/hangup`);
      assert.deepStrictEqual(connectionWebhookUrls(row.id, 'vobiz').answer, apps[0].answer_url);
      const g = await api(A, 'GET', '/');
      assert.strictEqual(g.body.data.connection.id, row.id);
      assert.strictEqual(g.body.data.managedNumbers, false, 'managed flow off by default');
      assert.ok(!g.text.includes(TOKEN_A));
    });

    await test('C4 the same carrier account cannot be connected by another workspace', async () => {
      const r = await api(B, 'POST', '/', { authId: AUTH_A, authToken: TOKEN_A });
      assert.strictEqual(r.status, 409);
      assert.strictEqual(errCode(r.body), 'ACCOUNT_IN_USE');
      const ok = await api(B, 'POST', '/', { authId: AUTH_B, authToken: TOKEN_B });
      assert.strictEqual(ok.status, 201, ok.text);
      connB = ok.body.data.connection;
    });

    await test('C5 numbers on the connected account are listed', async () => {
      const r = await api(A, 'GET', '/numbers');
      assert.strictEqual(r.status, 200, r.text);
      const list = r.body.data.numbers.map((n) => n.phoneNumber).sort();
      assert.deepStrictEqual(list, [NUM_A1, NUM_A2].sort());
      assert.ok(r.body.data.numbers.every((n) => n.usable && !n.linked));
    });

    await test('C6 linking: ownership proof, tenant-checked agent, number attached to our application', async () => {
      const notMine = await api(A, 'POST', '/numbers', { phoneNumber: NUM_B1 });
      assert.strictEqual(notMine.status, 404);
      assert.strictEqual(errCode(notMine.body), 'NUMBER_NOT_ON_ACCOUNT');
      const otherAgent = await api(A, 'POST', '/numbers', { phoneNumber: NUM_A1, agentId: agentB.id });
      assert.strictEqual(otherAgent.status, 404);
      assert.strictEqual(errCode(otherAgent.body), 'AGENT_NOT_FOUND');
      const r = await api(A, 'POST', '/numbers', { phoneNumber: NUM_A1, agentId: agentA.id });
      assert.strictEqual(r.status, 201, r.text);
      assert.strictEqual(r.body.data.inboundReady, true);
      const row = await prisma.phoneNumber.findFirst({ where: { phoneNumber: NUM_A1 } });
      assert.strictEqual(row.userId, A);
      assert.strictEqual(row.source, 'byoc');
      assert.strictEqual(row.connectionId, connA.id);
      assert.strictEqual(row.kycStatus, 'verified');
      assert.strictEqual(row.status, 'active');
      assert.strictEqual(row.assignedAgentId, agentA.id);
      assert.ok(row.inboundLinkedAt);
      const cfg = await prisma.inboundConfig.findFirst({ where: { phoneNumberId: row.id } });
      assert.strictEqual(cfg.agentId, agentA.id);
      const carrierNum = accounts.get(AUTH_A).numbers.find((n) => n.e164 === NUM_A1);
      const appId = (await prisma.carrierConnection.findFirst({ where: { id: connA.id } })).applicationId;
      assert.strictEqual(carrierNum.application_id, appId);
      const b1 = await api(B, 'POST', '/numbers', { phoneNumber: NUM_B1, agentId: agentB.id });
      assert.strictEqual(b1.status, 201, b1.text);
    });

    await test('C7 one number per account', async () => {
      const r = await api(A, 'POST', '/numbers', { phoneNumber: NUM_A2 });
      assert.strictEqual(r.status, 409);
      assert.strictEqual(errCode(r.body), 'NUMBER_LIMIT');
    });

    await test('C8 webhooks: only this connection\'s token, no replay, own numbers and calls only', async () => {
      clearVobizReplayCacheForTesting();
      const inbound = { Direction: 'inbound', From: '+919800000001', To: NUM_A1, CallUUID: uid() };
      const ok = await hook(connA.id, 'answer', TOKEN_A, inbound, { nonce: 'n-ok-1' });
      assert.strictEqual(ok.status, 200, ok.text);
      const replay = await hook(connA.id, 'answer', TOKEN_A, inbound, { nonce: 'n-ok-1' });
      assert.strictEqual(replay.status, 403, 'replayed nonce refused');
      const unsigned = await hook(connA.id, 'answer', null, inbound);
      assert.strictEqual(unsigned.status, 401);
      const otherToken = await hook(connA.id, 'answer', TOKEN_B, inbound);
      assert.strictEqual(otherToken.status, 401, 'another customer\'s token refused');
      if (process.env.VOBIZ_AUTH_TOKEN) {
        const mainToken = await hook(connA.id, 'answer', process.env.VOBIZ_AUTH_TOKEN, inbound);
        assert.strictEqual(mainToken.status, 401, 'our main token is not accepted on a customer path');
      }
      const crossNumber = await hook(connA.id, 'answer', TOKEN_A, { ...inbound, To: NUM_B1 });
      assert.strictEqual(crossNumber.status, 403, 'a number of another connection is refused');
      const unknown = await hook(uid(), 'answer', TOKEN_A, inbound);
      assert.strictEqual(unknown.status, 403, 'unknown connection refused');
      const callB = await prisma.call.create({ data: { userId: B, agentId: agentB.id, recipientPhoneNumber: '+919811100001', status: 'ringing' } });
      const crossCall = await hook(connA.id, 'hangup', TOKEN_A, { CallUUID: uid() }, { query: `?callId=${callB.id}` });
      assert.strictEqual(crossCall.status, 403, 'another workspace\'s call refused');
      const ownCall = await hook(connB.id, 'hangup', TOKEN_B, { CallUUID: uid() }, { query: `?callId=${callB.id}` });
      assert.strictEqual(ownCall.status, 200, 'own call accepted');
      assert.ok(/xml/.test(crossCall.text) || crossCall.text.includes('<Response>'));
    });

    await test('C9 calls use the customer\'s own keys', async () => {
      const { VobizProvider } = require('../dist/providers/vobiz/VobizProvider');
      const creds = await new VobizProvider().getAuthCredentials(A);
      assert.strictEqual(creds.authId, AUTH_A);
      assert.strictEqual(creds.authToken, TOKEN_A);
    });

    await test('C10 a customer\'s own number is never released at the carrier', async () => {
      const r = await releaseCarrierNumber({ phoneNumber: NUM_A1, telephonyProvider: 'vobiz', source: 'byoc' });
      assert.deepStrictEqual(r, { result: 'already_gone' });
      const before = carrierLog.length;
      const row = await prisma.phoneNumber.findFirst({ where: { phoneNumber: NUM_B1 } });
      const out = await UsageSyncService.releaseNumber(row.id, B);
      assert.deepStrictEqual(out, { released: true });
      const calls = carrierLog.slice(before);
      assert.ok(calls.some((c) => c.method === 'DELETE' && c.path.endsWith(`/numbers/${encodeURIComponent(NUM_B1)}/application`)), 'detached');
      assert.ok(!calls.some((c) => c.method === 'DELETE' && /\/numbers\/[^/]+$/.test(c.path)), 'never released');
      assert.strictEqual(await prisma.phoneNumber.count({ where: { phoneNumber: NUM_B1 } }), 0);
      assert.ok(accounts.get(AUTH_B).numbers.some((n) => n.e164 === NUM_B1), 'still on the customer account');
    });

    await test('C11 health job: low balance warned once a day; refused keys mark the connection invalid', async () => {
      accounts.get(AUTH_A).balance = 50;
      const first = await checkConnection(connA.id);
      assert.strictEqual(first.lowBalance, 1);
      const second = await checkConnection(connA.id);
      assert.strictEqual(second.lowBalance, 0, 'not repeated within a day');
      assert.strictEqual(await prisma.systemAlert.count({ where: { userId: A, type: 'CARRIER_BALANCE_LOW' } }), 1);
      accounts.get(AUTH_A).numbers.find((n) => n.e164 === NUM_A1).application_id = null; // changed in their console
      const fix = await checkConnection(connA.id);
      assert.strictEqual(fix.reattached, 1, 're-attached to our application');
      accounts.get(AUTH_B).token = 'rotated_elsewhere_123';
      const bad = await checkConnection(connB.id);
      assert.strictEqual(bad.invalid, 1);
      const rowB = await prisma.carrierConnection.findFirst({ where: { id: connB.id } });
      assert.strictEqual(rowB.status, 'invalid_credentials');
      assert.strictEqual(await CarrierConnectionService.getActiveCredentials(B, 'vobiz'), null, 'no calls with refused keys');
    });

    await test('C14 inbound: a number whose connection is not active is refused politely', async () => {
      const callUuid = uid();
      await prisma.phoneNumber.create({ data: { phoneNumber: '+918800000777', userId: B, source: 'byoc', connectionId: connB.id, telephonyProvider: 'vobiz', countryCode: 'IN', kycStatus: 'verified', status: 'active', assignedAgentId: agentB.id } });
      const r = await InboundCallService.handleInboundCall({ CallUUID: callUuid, From: '+919800000002', To: '+918800000777', CallStatus: 'ringing' });
      assert.strictEqual(r.success, false);
      assert.ok(/not connected/.test(r.errorMessage), r.errorMessage);
      assert.ok(!/vobiz/i.test(r.spokenMessage || ''));
    });

    await test('C12 disconnect: detached, our application deleted, token wiped, numbers out of service', async () => {
      const r = await api(A, 'DELETE', '/');
      assert.strictEqual(r.status, 200, r.text);
      assert.strictEqual(r.body.data.disconnected, true);
      assert.strictEqual(accounts.get(AUTH_A).apps.length, 0, 'our application removed from their account');
      assert.ok(accounts.get(AUTH_A).numbers.every((n) => !n.application_id));
      const row = await prisma.carrierConnection.findFirst({ where: { id: connA.id } });
      assert.strictEqual(row.status, 'revoked');
      assert.strictEqual(row.authTokenEnc, '');
      const num = await prisma.phoneNumber.findFirst({ where: { phoneNumber: NUM_A1 } });
      assert.strictEqual(num.status, 'disconnected');
      assert.strictEqual((await api(A, 'GET', '/')).body.data.connection, null);
      const again = await api(A, 'POST', '/', { authId: AUTH_A, authToken: TOKEN_A });
      assert.strictEqual(again.status, 201, again.text);
      const back = await prisma.phoneNumber.findFirst({ where: { phoneNumber: NUM_A1 } });
      assert.strictEqual(back.status, 'active', 'reconnecting the same account restores its number');
    });

    await test('C13 managed numbers & KYC switch: off by default, refused with a pointer; on restores it', async () => {
      PlatformConfigService.resetForTests();
      const off = await fetch(`${base}/managed-only`);
      assert.strictEqual(off.status, 410);
      const body = await off.json();
      assert.strictEqual(body.code, 'MANAGED_NUMBERS_OFF');
      assert.ok(/own carrier account/.test(body.error));
      PlatformConfigService.overrideSwitchesForTests({ managedNumbers: true });
      const on = await fetch(`${base}/managed-only`);
      assert.strictEqual(on.status, 200);
      PlatformConfigService.resetForTests();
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
