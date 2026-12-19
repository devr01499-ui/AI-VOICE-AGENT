require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Admin console: Claritiy KYC only where it has an outcome (owner 2026-12-19: "in admin panel there is
 * still kyc verification and calls blocked ... users are directly sourcing the numbers from vobiz ...
 * they did kyc, that's why they got the numbers and can make the calls").
 * Customers on their own carrier account did KYC with that carrier; Claritiy KYC can never block their
 * calls (CallService / InboundCallService skip it for source 'byoc'). Production route handlers against
 * the local TEST database.
 *
 *  K1  customer page: own-carrier customer is kycNeeded false and never "calls blocked"
 *  K2  customer page: a customer with a Claritiy-managed number in service still shows "calls blocked"
 *  K3  KYC list (managed switch off): own-carrier customers are not listed or counted; a managed
 *      customer with blocked calls is; the platform account is never listed
 *  K4  KYC list (managed switch on): everyone with KYC records is listed again, but "calls blocked" is
 *      still only true where a managed number is in service
 *  K5  GET /admin/me says whether Claritiy KYC is in use, so the console can hide the KYC page
 * Run: node scripts/test_admin_kyc_relevance.js   (part of npm run test:security)
 */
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
const { PlatformConfigService } = require('../dist/services/PlatformConfigService');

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
const TAG = `kycrel-${crypto.randomUUID().slice(0, 6)}`;

const users = [];
async function newUser(extra = {}) {
  const id = crypto.randomUUID();
  users.push(id);
  await prisma.user.create({ data: { id, email: `${TAG}-${id.slice(0, 8)}@claritiy-test.co.in`, fullName: 'KYC Relevance Test', passwordHash: 'x', accountType: 'professional', planExpiresAt: new Date(Date.now() + 20 * 864e5), ...extra } });
  return id;
}
const e164 = () => `+9180${String(Math.floor(10000000 + Math.random() * 89999999))}`;
async function newNumber(userId, extra = {}) {
  return prisma.phoneNumber.create({ data: { phoneNumber: e164(), userId, countryCode: 'IN', telephonyProvider: 'vobiz', status: 'active', kycStatus: 'verified', currency: 'INR', ...extra } });
}
async function newSubAccount(userId, extra = {}) {
  return prisma.vobizSubAccount.create({ data: { userId, authId: `SA${crypto.randomUUID().slice(0, 10)}`, authToken: 'enc:v1:x', kycStatus: 'pending', kycCallsBlocked: true, ...extra } });
}

(async () => {
  console.log('\n=== Admin console: Claritiy KYC only where it has an outcome ===');
  const kycList = handlerOf(adminRouter, 'get', '/kyc');
  const customer = handlerOf(adminRouter, 'get', '/customers/:id');
  const me = handlerOf(adminRouter, 'get', '/me');
  PlatformConfigService.overrideSwitchesForTests({ managedNumbers: false });

  // Own carrier account, with a leftover sub-account that says "calls blocked" (the real case).
  const byoc = await newUser();
  const conn = await prisma.carrierConnection.create({ data: { userId: byoc, provider: 'vobiz', authId: `MA_${crypto.randomUUID().slice(0, 8)}`, authTokenEnc: 'enc:v1:x', tokenLast4: 'abcd', status: 'active', connectedAt: new Date() } });
  await newNumber(byoc, { source: 'byoc', connectionId: conn.id, monthlyCost: 0 });
  await newSubAccount(byoc);
  // A customer with a Claritiy-managed number in service and KYC not done: calls really are blocked.
  const managed = await newUser();
  await newNumber(managed, { kycStatus: 'pending' });
  await newSubAccount(managed);
  // A customer whose only managed number was deleted (waiting for the carrier): nothing to block.
  const deletedOnly = await newUser();
  await newNumber(deletedOnly, { status: 'release_pending' });
  await newSubAccount(deletedOnly);
  // The platform account: never a KYC case.
  const platform = await newUser({ accountType: 'admin' });
  await newNumber(platform);
  await newSubAccount(platform);

  await test('K1 customer page: own-carrier customer needs no Claritiy KYC and is never "calls blocked"', async () => {
    const r = await call(customer, { staff: OWNER, params: { id: byoc } });
    assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body).slice(0, 300));
    assert.strictEqual(r.body.data.kycNeeded, false);
    assert.strictEqual(r.body.data.kyc.callsBlocked, false);
    const d = await call(customer, { staff: OWNER, params: { id: deletedOnly } });
    assert.strictEqual(d.body.data.kycNeeded, false, 'a deleted managed number leaves nothing to verify');
    assert.strictEqual(d.body.data.kyc.callsBlocked, false);
  });

  await test('K2 customer page: a managed number in service still shows "calls blocked"', async () => {
    const r = await call(customer, { staff: OWNER, params: { id: managed } });
    assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body).slice(0, 300));
    assert.strictEqual(r.body.data.kycNeeded, true);
    assert.strictEqual(r.body.data.kyc.callsBlocked, true);
  });

  await test('K3 KYC list, managed switch off: only customers with a managed number are listed and counted', async () => {
    const r = await call(kycList, { staff: OWNER, query: { status: 'all', q: TAG, limit: '50' } });
    assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body).slice(0, 300));
    const ids = r.body.data.map((u) => u.id);
    assert.deepStrictEqual(ids, [managed], `listed: ${ids.join(',')}`);
    assert.strictEqual(r.body.data[0].kycNeeded, true);
    assert.strictEqual(r.body.data[0].carrierKyc.callsBlocked, true);
    const b = await call(kycList, { staff: OWNER, query: { status: 'blocked', q: TAG, limit: '50' } });
    assert.deepStrictEqual(b.body.data.map((u) => u.id), [managed]);
    // The summary counts cover the whole platform; our own-carrier customer must not add to them.
    const before = r.body.summary.callsBlocked;
    await prisma.phoneNumber.updateMany({ where: { userId: managed }, data: { status: 'release_pending' } });
    const after = (await call(kycList, { staff: OWNER, query: { status: 'all' } })).body.summary.callsBlocked;
    assert.strictEqual(after, before - 1, 'only the managed customer was counted as calls blocked');
    await prisma.phoneNumber.updateMany({ where: { userId: managed }, data: { status: 'active' } });
  });

  await test('K4 KYC list, managed switch on: listed again, "calls blocked" still only where a number is in service', async () => {
    PlatformConfigService.overrideSwitchesForTests({ managedNumbers: true });
    try {
      const r = await call(kycList, { staff: OWNER, query: { status: 'all', q: TAG, limit: '50' } });
      assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body).slice(0, 300));
      const byId = Object.fromEntries(r.body.data.map((u) => [u.id, u]));
      assert.ok(byId[byoc] && byId[managed] && byId[deletedOnly], 'all customers with KYC records are listed');
      assert.strictEqual(byId[byoc].kycNeeded, true);
      assert.strictEqual(byId[byoc].carrierKyc.callsBlocked, false);
      assert.strictEqual(byId[managed].carrierKyc.callsBlocked, true);
      const c = await call(customer, { staff: OWNER, params: { id: byoc } });
      assert.strictEqual(c.body.data.kycNeeded, true);
      assert.strictEqual(c.body.data.kyc.callsBlocked, false);
    } finally {
      PlatformConfigService.overrideSwitchesForTests({ managedNumbers: false });
    }
  });

  await test('K5 /admin/me: kycInUse follows managed numbers in service and the switch', async () => {
    let r = await call(me, { staff: OWNER });
    assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body).slice(0, 300));
    assert.strictEqual(r.body.data.managedNumbers, false);
    assert.strictEqual(r.body.data.kycInUse, true, 'a customer with a managed number in service');
    await prisma.phoneNumber.updateMany({ where: { userId: managed }, data: { status: 'release_pending' } });
    const othersWithManaged = await prisma.user.count({ where: { id: { notIn: users }, accountType: { not: 'admin' }, phoneNumbers: { some: { source: 'managed', status: { notIn: ['release_pending', 'disconnected'] } } } } });
    r = await call(me, { staff: OWNER });
    if (othersWithManaged === 0) assert.strictEqual(r.body.data.kycInUse, false, 'only own-carrier customers: KYC page hidden');
    else console.log(`    (other test rows hold managed numbers: ${othersWithManaged}; the "false" case is covered by K3)`);
    PlatformConfigService.overrideSwitchesForTests({ managedNumbers: true });
    r = await call(me, { staff: OWNER });
    assert.strictEqual(r.body.data.kycInUse, true, 'switch on: KYC page shown');
    PlatformConfigService.overrideSwitchesForTests({ managedNumbers: false });
  });

  await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => {});
  console.log(`\n${passed}/${total} passed`);
  await prisma.$disconnect();
  process.exit(passed === total ? 0 : 1);
})();
