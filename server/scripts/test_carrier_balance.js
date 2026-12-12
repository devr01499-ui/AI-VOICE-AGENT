require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Carrier main account balance in the admin console + low-balance alert (owner 2026-12-12).
 * Production code (CarrierBalanceService, the real admin route handlers) against the local TEST
 * database; the carrier is a fake fetch, email is a fake Resend client. Nothing real is called.
 *  C1 the documented call GET /api/v1/Account/{auth_id}/balance/INR with the server's credentials;
 *     the credentials never come back in the answer
 *  C2 one carrier call per minute however often the page is opened; refresh at most every 15 s
 *  C3 failures are reported in plain words, never as a zero balance; no credentials = nothing asked
 *  C4 owner-only routes: the page loads with the default Rs 500 level; other roles cannot open it
 *  C5 the alert level: reason required, only whole rupees 0..1 crore, audited before/after
 *  C6 the background check opens ONE alert (also when two servers check at once), emails the owner
 *     once, never shows it in a customer's bell, and closes it when the balance is back up
 * Run: npm run test:carrier-balance   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');

// Fake email client (loaded before the service).
const emails = [];
require.cache[require.resolve('resend')] = {
  id: require.resolve('resend'), filename: require.resolve('resend'), loaded: true,
  exports: { Resend: class { constructor() { this.emails = { send: async (m) => { emails.push(m); return { data: { id: 'em_test' } }; } }; } } },
};

const { prisma } = require('../dist/lib/prisma');
const { env } = require('../dist/config/env');
const svc = require('../dist/services/CarrierBalanceService');
const { adminRouter } = require('../dist/routes/adminRoutes');
const { getPermissionsForRole } = require('../dist/admin/permissions');
const { NotificationService } = require('../dist/services/NotificationService');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}
function layersOf(method, path) {
  const layer = adminRouter.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
  if (!layer) throw new Error(`route ${method.toUpperCase()} ${path} not found`);
  return layer.route.stack.map((s) => s.handle);
}
function call(fn, { query = {}, body = {}, staff, headers = {} } = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {} };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; resolve(res); return res; };
    res.setHeader = () => {};
    const req = { params: {}, query, body, headers, ip: '127.0.0.1', path: '/carrier-balance', get: () => 'test-agent', staff, app: { get: () => 1 } };
    Promise.resolve(fn(req, res, (err) => resolve({ statusCode: 'next', body: String(err && err.stack || err) })))
      .catch((e) => resolve({ statusCode: 'threw', body: String(e && e.stack || e) }));
  });
}

// Fake carrier.
const AUTH_ID = 'MA_TESTBAL01';
const AUTH_TOKEN = `tok_${crypto.randomBytes(12).toString('hex')}`;
const seen = [];
let carrier = { status: 200, body: { account_id: AUTH_ID, balance: 1234.5, available_balance: 1200, currency: 'INR' } };
const realFetch = global.fetch;
global.fetch = async (url, init = {}) => {
  seen.push({ url: String(url), headers: init.headers || {} });
  if (carrier.throws) { const e = new Error('timed out'); e.name = carrier.throws; throw e; }
  const text = typeof carrier.body === 'string' ? carrier.body : JSON.stringify(carrier.body);
  return { ok: carrier.status >= 200 && carrier.status < 300, status: carrier.status, text: async () => text };
};
const setBalance = (available, balance = available) => { carrier = { status: 200, body: { account_id: AUTH_ID, balance, available_balance: available, currency: 'INR' } }; };

const OWNER = { id: crypto.randomUUID(), email: `owner-${crypto.randomUUID().slice(0, 6)}@claritiy-test.co.in`, name: 'Owner', role: 'owner', status: 'active' };
const customerId = crypto.randomUUID();

async function clean() {
  await prisma.systemAlert.deleteMany({ where: { type: svc.CARRIER_BALANCE_ALERT_TYPE } });
  await prisma.adminSetting.deleteMany({ where: { key: svc.CARRIER_BALANCE_SETTING_KEY } });
}

async function main() {
  console.log('\n--- CARRIER MAIN ACCOUNT BALANCE ---');
  const prevEnv = { id: env.VOBIZ_AUTH_ID, token: env.VOBIZ_AUTH_TOKEN, url: env.VOBIZ_API_URL, resend: process.env.RESEND_API_KEY };
  env.VOBIZ_AUTH_ID = AUTH_ID;
  env.VOBIZ_AUTH_TOKEN = AUTH_TOKEN;
  env.VOBIZ_API_URL = 'https://api.vobiz.ai';
  process.env.RESEND_API_KEY = 're_test_key';
  await clean();
  await prisma.staffUser.create({ data: { id: OWNER.id, email: OWNER.email, name: OWNER.name, role: 'owner', status: 'active' } });
  await prisma.user.create({ data: { id: customerId, email: `cb-${customerId.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Customer', passwordHash: 'x', accountType: 'developer' } });

  try {
    await test('C1 the documented balance call with the server\'s credentials; they never come back', async () => {
      svc.resetCarrierBalanceForTests();
      seen.length = 0;
      const b = await svc.getMasterBalance();
      assert.strictEqual(seen.length, 1);
      assert.strictEqual(seen[0].url, `https://api.vobiz.ai/api/v1/Account/${AUTH_ID}/balance/INR`);
      assert.strictEqual(seen[0].headers['X-Auth-ID'], AUTH_ID);
      assert.strictEqual(seen[0].headers['X-Auth-Token'], AUTH_TOKEN);
      assert.deepStrictEqual([b.ok, b.balance, b.availableBalance, b.currency], [true, 1234.5, 1200, 'INR']);
      assert.strictEqual(svc.spendable(b), 1200, 'the spendable amount is used');
      const view = JSON.stringify(await svc.carrierBalanceView());
      assert.ok(!view.includes(AUTH_TOKEN) && !view.includes(AUTH_ID), 'no credentials in what the console receives');
    });

    await test('C2 one carrier call per minute; a refresh re-asks at most every 15 seconds', async () => {
      svc.resetCarrierBalanceForTests();
      seen.length = 0;
      await Promise.all([svc.getMasterBalance(), svc.getMasterBalance(), svc.getMasterBalance()]);
      await svc.getMasterBalance();
      assert.strictEqual(seen.length, 1, 'opened four times: asked once');
      await svc.getMasterBalance({ fresh: true });
      assert.strictEqual(seen.length, 1, 'refresh within 15 s: still the same answer');
      const realNow = Date.now;
      try {
        Date.now = () => realNow() + 16_000;
        setBalance(999);
        const b = await svc.getMasterBalance({ fresh: true });
        assert.strictEqual(seen.length, 2, 'refresh after 15 s asks again');
        assert.strictEqual(b.availableBalance, 999);
        await svc.getMasterBalance();
        assert.strictEqual(seen.length, 2);
      } finally {
        Date.now = realNow;
      }
    });

    await test('C3 failures are plain words and never a zero balance; no credentials means nothing is asked', async () => {
      const cases = [
        [{ status: 401, body: { error: 'unauthorized' } }, /refused the server's credentials/],
        [{ status: 503, body: 'down' }, /HTTP 503/],
        [{ status: 200, body: '<html>oops</html>' }, /without a balance/],
        [{ status: 200, body: { balance: 'lots' } }, /without a balance/],
        [{ throws: 'TimeoutError' }, /within 10 seconds/],
        [{ throws: 'TypeError' }, /could not be reached/],
      ];
      for (const [c, re] of cases) {
        svc.resetCarrierBalanceForTests();
        carrier = c;
        const b = await svc.getMasterBalance();
        assert.strictEqual(b.ok, false, JSON.stringify(c));
        assert.strictEqual(b.balance, null);
        assert.strictEqual(b.availableBalance, null);
        assert.ok(re.test(b.error), `${JSON.stringify(c)} -> ${b.error}`);
        assert.ok(!String(b.error).includes(AUTH_TOKEN));
      }
      svc.resetCarrierBalanceForTests();
      seen.length = 0;
      env.VOBIZ_AUTH_ID = 'MA_PLACEHOLDER';
      try {
        const b = await svc.getMasterBalance();
        assert.deepStrictEqual([b.configured, b.ok], [false, false]);
        assert.strictEqual(seen.length, 0, 'nothing asked');
        assert.strictEqual(await svc.checkCarrierBalance(), 'not_configured');
      } finally {
        env.VOBIZ_AUTH_ID = AUTH_ID;
        svc.resetCarrierBalanceForTests();
        setBalance(1200, 1234.5);
      }
    });

    await test('C4 owner-only page: loads with the default Rs 500 level; signed-out and other roles are refused', async () => {
      const [gate, handler] = layersOf('get', '/carrier-balance');
      const out = await call(handler, { staff: OWNER });
      assert.strictEqual(out.statusCode, 200, JSON.stringify(out.body));
      const d = out.body.data;
      assert.deepStrictEqual([d.ok, d.availableBalance, d.lowBalanceInr, d.low, d.openAlert], [true, 1200, 500, false, null]);
      const anon = await call(gate, {});
      assert.ok([401, 403].includes(anon.statusCode), `signed out: ${anon.statusCode}`);
      for (const role of ['admin', 'sales', 'support', 'finance']) {
        assert.ok(!getPermissionsForRole(role).includes('settings:manage'), `${role} cannot open it`);
      }
      assert.ok(getPermissionsForRole('owner').includes('settings:manage'));
      const [gatePut] = layersOf('put', '/carrier-balance/alert-level');
      const anonPut = await call(gatePut, { body: { lowBalanceInr: 1, reason: 'test' } });
      assert.ok([401, 403].includes(anonPut.statusCode));
    });

    await test('C5 alert level: reason required, whole rupees 0 to 1 crore only, audited before and after', async () => {
      const [, put] = layersOf('put', '/carrier-balance/alert-level');
      const noReason = await call(put, { staff: OWNER, body: { lowBalanceInr: 2000 } });
      assert.strictEqual(noReason.statusCode, 400);
      for (const bad of [-1, 2.5, 'abc', 10_000_001, null, { a: 1 }]) {
        const r = await call(put, { staff: OWNER, body: { lowBalanceInr: bad, reason: 'test level' } });
        assert.strictEqual(r.statusCode, 400, `${JSON.stringify(bad)} refused`);
      }
      assert.strictEqual(await svc.getLowBalanceThreshold(), 500, 'nothing saved by refused requests');
      const okRes = await call(put, { staff: OWNER, body: { lowBalanceInr: 2000, reason: 'Claims cost about Rs 800 each' }, headers: { 'x-request-id': `cb-${crypto.randomUUID().slice(0, 8)}` } });
      assert.strictEqual(okRes.statusCode, 200, JSON.stringify(okRes.body));
      assert.deepStrictEqual([okRes.body.data.lowBalanceInr, okRes.body.data.low], [2000, true], '1200 < 2000: shown as low');
      assert.strictEqual(await svc.getLowBalanceThreshold(), 2000);
      const log = await prisma.adminAuditLog.findFirst({ where: { action: 'platform:carrier_balance_alert_level', staffId: OWNER.id }, orderBy: { createdAt: 'desc' } });
      assert.ok(log, 'audited');
      assert.deepStrictEqual([log.before.lowBalanceInr, log.after.lowBalanceInr, log.reason], [500, 2000, 'Claims cost about Rs 800 each']);
      const zero = await call(put, { staff: OWNER, body: { lowBalanceInr: '0', reason: 'alerts off' } });
      assert.strictEqual(zero.statusCode, 200, '0 = never alert');
      await call(put, { staff: OWNER, body: { lowBalanceInr: 500, reason: 'back to default' } });
    });

    await test('C6 one alert and one email when low (also with two servers), never in a customer bell, closed when topped up', async () => {
      await prisma.systemAlert.deleteMany({ where: { type: svc.CARRIER_BALANCE_ALERT_TYPE } });
      emails.length = 0;
      svc.resetCarrierBalanceForTests();
      setBalance(320.75, 400);
      const [a, b] = await Promise.all([svc.checkCarrierBalance(), svc.checkCarrierBalance()]);
      assert.deepStrictEqual([a, b].sort(), ['alert_already_open', 'alert_opened'], `${a}, ${b}`);
      const open = await prisma.systemAlert.findMany({ where: { type: svc.CARRIER_BALANCE_ALERT_TYPE, isResolved: false } });
      assert.strictEqual(open.length, 1, 'exactly one alert');
      assert.deepStrictEqual([open[0].userId, open[0].severity], [null, 'critical']);
      assert.ok(/Rs 320\.75 left \(alert level Rs 500\)/.test(open[0].message), open[0].message);
      const mine = emails.filter((m) => m.to === OWNER.email);
      assert.strictEqual(mine.length, 1, 'the owner is emailed once');
      assert.ok(/balance is low: Rs 320\.75 left/.test(mine[0].subject));
      assert.ok(!JSON.stringify(emails).includes(AUTH_TOKEN));

      svc.resetCarrierBalanceForTests();
      assert.strictEqual(await svc.checkCarrierBalance(), 'alert_already_open', 'next check: no second alert');
      assert.strictEqual(emails.filter((m) => m.to === OWNER.email).length, 1, 'no second email');

      const bell = await NotificationService.getForUser(customerId);
      assert.ok(!bell.some((n) => /Carrier main account/.test(n.title || '') || /carrier main account/.test(n.message || '')), 'not in a customer bell');

      const [, handler] = layersOf('get', '/carrier-balance');
      const page = await call(handler, { staff: OWNER });
      assert.strictEqual(page.body.data.low, true);
      assert.ok(page.body.data.openAlert && page.body.data.openAlert.id === open[0].id);

      svc.resetCarrierBalanceForTests();
      setBalance(5000);
      assert.strictEqual(await svc.checkCarrierBalance(), 'alert_closed');
      assert.strictEqual(await prisma.systemAlert.count({ where: { type: svc.CARRIER_BALANCE_ALERT_TYPE, isResolved: false } }), 0);
      svc.resetCarrierBalanceForTests();
      assert.strictEqual(await svc.checkCarrierBalance(), 'ok');

      svc.resetCarrierBalanceForTests();
      carrier = { status: 500, body: 'x' };
      assert.strictEqual(await svc.checkCarrierBalance(), 'unavailable', 'a failed read opens nothing');
      assert.strictEqual(await prisma.systemAlert.count({ where: { type: svc.CARRIER_BALANCE_ALERT_TYPE, isResolved: false } }), 0);
    });
  } finally {
    env.VOBIZ_AUTH_ID = prevEnv.id;
    env.VOBIZ_AUTH_TOKEN = prevEnv.token;
    env.VOBIZ_API_URL = prevEnv.url;
    if (prevEnv.resend === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = prevEnv.resend;
    global.fetch = realFetch;
  }
}

main()
  .catch((err) => { console.error(err); total++; })
  .finally(async () => {
    await clean().catch(() => {});
    await prisma.adminAuditLog.deleteMany({ where: { staffId: OWNER.id } }).catch(() => {});
    await prisma.staffUser.deleteMany({ where: { id: OWNER.id } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: customerId } }).catch(() => {});
    await prisma.$disconnect();
    console.log(`CARRIER BALANCE: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed`);
    process.exit(passed === total ? 0 : 1);
  });
