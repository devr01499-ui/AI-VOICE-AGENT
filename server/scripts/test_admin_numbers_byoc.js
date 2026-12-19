require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Admin console after the KYC / number changes (owner 2026-12-19: "we had done many changes with kyc
 * and number part, update the admin console accordingly"). Production route handlers against the
 * local TEST database.
 *
 *  N1  GET /admin/numbers says where each number comes from (own carrier account or Claritiy) and,
 *      for a number the customer deleted that the carrier has not released yet, since when and why
 *  N2  GET /admin/carrier-connections lists every own-carrier connection with its health and
 *      numbers, and never sends the carrier token (encrypted or not) or the full Auth ID
 *  N3  POST /admin/numbers/:id/retry-release: reason required, audited, only for a deleted managed
 *      number; it releases the number and removes it
 *  N4  GET /admin/kyc: a paying customer on their own carrier account is not "KYC not started"
 *      (their carrier did KYC); each row says when the customer uses their own carrier account
 *  N5  GET /admin/customers/:id shows the customer's carrier connection (no secrets) and each
 *      number's source
 * Run: npm run test:admin-numbers   (part of npm run test:security)
 */
// No carrier keys and no outside network in this test: a release must never reach a real carrier.
for (const k of ['VOBIZ_AUTH_ID', 'VOBIZ_AUTH_TOKEN', 'PLIVO_AUTH_ID', 'PLIVO_AUTH_TOKEN']) process.env[k] = '';
const realFetch = global.fetch;
global.fetch = async (url, opts) => {
  const u = String(url);
  if (/^https?:\/\/(127\.0\.0\.1|localhost)/.test(u)) return realFetch(url, opts);
  throw new Error(`outside network blocked in test: ${u}`);
};

const assert = require('assert');
const crypto = require('crypto');
const { prisma } = require('../dist/lib/prisma');
const { adminRouter } = require('../dist/routes/adminRoutes');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}
function handlerOf(router, method, path) {
  const layer = router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
  if (!layer) throw new Error(`route ${method.toUpperCase()} ${path} not found`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}
function call(fn, { params = {}, query = {}, body = {}, staff } = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {} };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; resolve(res); return res; };
    res.send = (b) => { res.body = b; resolve(res); return res; };
    res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
    const req = { params, query, body, headers: {}, ip: '127.0.0.1', get: () => 'test-agent', staff, app: { get: () => 1 } };
    Promise.resolve(fn(req, res, (err) => resolve({ statusCode: 'next', body: String(err && err.stack || err) })))
      .catch((e) => resolve({ statusCode: 'threw', body: String(e && e.stack || e) }));
  });
}
const OWNER = { id: `owner-${crypto.randomUUID().slice(0, 8)}`, email: 'owner@claritiy-test.co.in', name: 'Owner', role: 'owner', status: 'active' };

const users = [];
async function newUser(extra = {}) {
  const id = crypto.randomUUID();
  users.push(id);
  await prisma.user.create({ data: { id, email: `admnum-${id.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Admin Numbers Test', passwordHash: 'x', accountType: 'professional', planExpiresAt: new Date(Date.now() + 20 * 864e5), ...extra } });
  return id;
}
const e164 = () => `+9180${String(Math.floor(10000000 + Math.random() * 89999999))}`;
async function newNumber(userId, extra = {}) {
  return prisma.phoneNumber.create({ data: { phoneNumber: e164(), userId, countryCode: 'IN', telephonyProvider: 'vobiz', status: 'active', kycStatus: 'verified', currency: 'INR', ...extra } });
}
const TOKEN_ENC = 'enc:v1:SECRET-CIPHERTEXT-SHOULD-NEVER-LEAVE';
const AUTH_ID = `MA_BYOCTEST${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

(async () => {
  console.log('\n=== Admin console: numbers, own carrier connections, KYC ===');
  const listNumbers = handlerOf(adminRouter, 'get', '/numbers');
  const listConnections = handlerOf(adminRouter, 'get', '/carrier-connections');
  const retryRelease = handlerOf(adminRouter, 'post', '/numbers/:id/retry-release');
  const kycList = handlerOf(adminRouter, 'get', '/kyc');
  const customer = handlerOf(adminRouter, 'get', '/customers/:id');

  // Customer A: own carrier account (BYOC) with one linked number. Customer B: a managed number
  // they deleted that the carrier has not released yet, plus the audit entry the delete wrote.
  const a = await newUser();
  const conn = await prisma.carrierConnection.create({ data: { userId: a, provider: 'vobiz', authId: AUTH_ID, authTokenEnc: TOKEN_ENC, tokenLast4: 'wxyz', status: 'active', applicationId: 'app-1', lastHealthAt: new Date(), lastBalance: 512.5, balanceCurrency: 'INR', connectedAt: new Date() } });
  const byocNum = await newNumber(a, { source: 'byoc', connectionId: conn.id, monthlyCost: 0, inboundLinkedAt: new Date() });
  const b = await newUser();
  const pending = await newNumber(b, { status: 'release_pending' });
  const retryAfter = new Date(Date.now() + 9 * 864e5).toISOString();
  await prisma.auditLog.create({ data: { workspaceOwnerId: b, actorUserId: b, action: 'number.release_pending', targetId: pending.id, metadata: { reason: 'carrier cool-off after recent calls', retryAfter } } });
  const live = await newNumber(b);

  await test('N1 numbers list: source, carrier connection and why a deleted number is still listed', async () => {
    const r = await call(listNumbers, { staff: OWNER });
    assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
    const rows = r.body.data;
    const own = rows.find((n) => n.id === byocNum.id);
    assert.strictEqual(own.source, 'byoc');
    assert.deepStrictEqual({ provider: own.connection.provider, status: own.connection.status }, { provider: 'vobiz', status: 'active' });
    assert.strictEqual(own.connection.authTokenEnc, undefined);
    const p = rows.find((n) => n.id === pending.id);
    assert.strictEqual(p.status, 'release_pending');
    assert.ok(p.releasePending, 'a deleted number carries its release details');
    assert.strictEqual(p.releasePending.reason, 'carrier cool-off after recent calls');
    assert.strictEqual(p.releasePending.retryAfter, retryAfter);
    assert.ok(p.releasePending.since);
    const l = rows.find((n) => n.id === live.id);
    assert.strictEqual(l.source, 'managed');
    assert.strictEqual(l.releasePending, null);
  });

  await test('N2 carrier connections: health and numbers shown, token and full Auth ID never sent', async () => {
    const r = await call(listConnections, { staff: OWNER });
    assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
    const text = JSON.stringify(r.body);
    assert.ok(!text.includes('SECRET-CIPHERTEXT'), 'encrypted token must never be sent');
    assert.ok(!text.includes(AUTH_ID), 'full Auth ID must never be sent');
    assert.ok(!('authTokenEnc' in r.body.data[0]));
    const c = r.body.data.find((x) => x.id === conn.id);
    assert.ok(c, 'the connection is listed');
    assert.strictEqual(c.provider, 'vobiz');
    assert.strictEqual(c.status, 'active');
    assert.ok(c.authIdMasked.endsWith(AUTH_ID.slice(-4)) && c.authIdMasked.length < AUTH_ID.length + 4);
    assert.strictEqual(c.lastBalance, 512.5);
    assert.strictEqual(c.numbers, 1);
    assert.strictEqual(c.numbersInboundReady, 1);
    assert.strictEqual(c.user.id, a);
    assert.strictEqual(typeof r.body.summary.managedNumbers, 'boolean');
    assert.ok(r.body.summary.byStatus.active >= 1);
  });

  await test('N3 retry release: refused without a reason, for a live number, and for an own number', async () => {
    let r = await call(retryRelease, { staff: OWNER, params: { id: pending.id }, body: {} });
    assert.strictEqual(r.statusCode, 400, JSON.stringify(r.body));
    r = await call(retryRelease, { staff: OWNER, params: { id: live.id }, body: { reason: 'customer asked again' } });
    assert.strictEqual(r.statusCode, 409, JSON.stringify(r.body));
    r = await call(retryRelease, { staff: OWNER, params: { id: byocNum.id }, body: { reason: 'customer asked again' } });
    assert.strictEqual(r.statusCode, 409, JSON.stringify(r.body));
    r = await call(retryRelease, { staff: OWNER, params: { id: crypto.randomUUID() }, body: { reason: 'customer asked again' } });
    assert.strictEqual(r.statusCode, 404, JSON.stringify(r.body));
    assert.ok(await prisma.phoneNumber.findUnique({ where: { id: live.id } }), 'a live number is untouched');
  });

  await test('N3 retry release: a deleted managed number is released, removed and the action audited', async () => {
    const r = await call(retryRelease, { staff: OWNER, params: { id: pending.id }, body: { reason: 'carrier cool-off has ended' } });
    assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.data.released, true);
    assert.strictEqual(await prisma.phoneNumber.findUnique({ where: { id: pending.id } }), null);
    const log = await prisma.adminAuditLog.findFirst({ where: { action: 'numbers:retry_release', targetId: pending.id } });
    assert.ok(log, 'audited');
    assert.strictEqual(log.reason, 'carrier cool-off has ended');
    assert.strictEqual(log.customerId, b);
  });

  await test('N4 KYC: own-carrier customer is not "KYC not started" and is marked as own carrier', async () => {
    const r = await call(kycList, { staff: OWNER, query: { status: 'not_started', q: `admnum-${a.slice(0, 8)}` } });
    assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.data.length, 0, 'an own-carrier customer did KYC with their carrier');
    await prisma.kycDocument.create({ data: { userId: a, documentType: 'pan', status: 'pending' } });
    // Managed-number switch off (the default): Claritiy KYC has no outcome for this customer, so even
    // old KYC documents do not put them on the KYC page (test_admin_kyc_relevance.js).
    const r0 = await call(kycList, { staff: OWNER, query: { status: 'all', q: `admnum-${a.slice(0, 8)}` } });
    assert.strictEqual(r0.body.data.length, 0, 'switch off: own-carrier customer is not a KYC case');
    // Managed-number switch on: the managed flow's KYC page lists them, marked as own carrier.
    const { PlatformConfigService } = require('../dist/services/PlatformConfigService');
    PlatformConfigService.overrideSwitchesForTests({ managedNumbers: true });
    try {
      const plain = await newUser();
      const r2 = await call(kycList, { staff: OWNER, query: { status: 'not_started', q: `admnum-${plain.slice(0, 8)}` } });
      assert.strictEqual(r2.body.data.length, 1, 'a paying customer with no carrier account and no KYC is listed');
      assert.strictEqual(r2.body.data[0].ownCarrier, null);
      const again = await call(kycList, { staff: OWNER, query: { status: 'not_started', q: `admnum-${a.slice(0, 8)}` } });
      assert.strictEqual(again.body.data.length, 0, 'switch on: an own-carrier customer is still not "not started"');
      const r3 = await call(kycList, { staff: OWNER, query: { status: 'all', q: `admnum-${a.slice(0, 8)}` } });
      assert.strictEqual(r3.statusCode, 200, JSON.stringify(r3.body));
      assert.strictEqual(r3.body.data.length, 1);
      assert.deepStrictEqual(r3.body.data[0].ownCarrier, { provider: 'vobiz', status: 'active' });
    } finally {
      PlatformConfigService.overrideSwitchesForTests({ managedNumbers: false });
    }
    assert.strictEqual(typeof r.body.summary.managedNumbers, 'boolean');
  });

  await test('N5 customer profile: carrier connection without secrets, number source shown', async () => {
    const r = await call(customer, { staff: OWNER, params: { id: a } });
    assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
    const text = JSON.stringify(r.body);
    assert.ok(!text.includes('SECRET-CIPHERTEXT') && !text.includes(AUTH_ID));
    assert.strictEqual(r.body.data.carrierConnections.length, 1);
    assert.strictEqual(r.body.data.carrierConnections[0].status, 'active');
    assert.strictEqual(r.body.data.phoneNumbers[0].source, 'byoc');
  });

  // Clean up (cascades remove numbers, connections, KYC documents).
  await prisma.auditLog.deleteMany({ where: { workspaceOwnerId: { in: users } } }).catch(() => {});
  await prisma.adminAuditLog.deleteMany({ where: { customerId: { in: users } } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => {});
  console.log(`\n${passed}/${total} passed`);
  await prisma.$disconnect();
  process.exit(passed === total ? 0 : 1);
})();
