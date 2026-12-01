require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Admin console: overview accuracy, account editing, payment records/analysis and the sales CRM
 * (2026-12-01) — production route handlers against the local TEST database.
 *
 *  S1  Overview shows the metered Gemini tokens of the last 30 days (it used to say "not tracked")
 *  S2  Account details (name, contact number, GSTIN): validated, normalised, audited; email locked
 *
 * Run: npm run test:admin-sales   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const { prisma } = require('../dist/lib/prisma');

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
/** The permission a route declares (requireStaff(permission) is the first handler of the route). */
function call(fn, { params = {}, query = {}, body = {}, staff, headers = {} } = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {} };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; resolve(res); return res; };
    res.send = (b) => { res.body = b; resolve(res); return res; };
    res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
    const req = { params, query, body, headers, ip: '127.0.0.1', get: () => 'test-agent', staff };
    Promise.resolve(fn(req, res, (err) => resolve({ statusCode: 'next', body: String(err && err.stack || err) })))
      .catch((e) => resolve({ statusCode: 'threw', body: String(e && e.stack || e) }));
  });
}

const RUN = crypto.randomUUID().slice(0, 8);
const OWNER = { id: `owner-${RUN}`, email: `owner-${RUN}@claritiy-test.co.in`, name: 'Owner', role: 'owner', status: 'active' };
const users = [];
async function newUser(extra = {}) {
  const id = crypto.randomUUID();
  users.push(id);
  await prisma.user.create({ data: { id, email: `sales-${id.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Admin Sales Test', passwordHash: 'secret-hash', accountType: 'starter', ...extra } });
  return id;
}

async function main() {
  console.log('\n--- ADMIN CONSOLE: OVERVIEW, ACCOUNTS, PAYMENTS, CRM ---');
  const { adminRouter } = require('../dist/routes/adminRoutes');
  const h = (m, p) => handlerOf(adminRouter, m, p);

  await test('S1 overview reports the metered Gemini tokens of the last 30 days', async () => {
    const id = await newUser();
    const before = await call(h('get', '/metrics/overview'), { staff: OWNER });
    assert.strictEqual(before.statusCode, 200, JSON.stringify(before.body).slice(0, 300));
    const g0 = before.body.data.geminiTokenUsage;
    assert.strictEqual(g0.available, true, 'token usage is metered now');
    await prisma.geminiUsageEvent.create({ data: { userId: id, source: 'call', model: 'gemini-test', inputTokens: 700, outputTokens: 300, totalTokens: 1000, requests: 1, refId: `s1-${RUN}` } });
    await prisma.geminiUsageEvent.create({ data: { userId: id, source: 'call', model: 'gemini-test', totalTokens: 5000, requests: 1, refId: `s1-${RUN}`, createdAt: new Date(Date.now() - 45 * 86400000) } });
    const after = await call(h('get', '/metrics/overview'), { staff: OWNER });
    const g1 = after.body.data.geminiTokenUsage;
    assert.strictEqual(g1.totalTokens - g0.totalTokens, 1000, 'only the last 30 days count');
    assert.strictEqual(g1.requests - g0.requests, 1);
    assert.ok(!('note' in g1), 'no "not tracked" note any more');
  });

  await test('S2 account details: validated, normalised, audited; email and empty changes refused', async () => {
    const id = await newUser({ contactNumber: '+919000000001' });
    const edit = h('patch', '/customers/:id/account');
    const bad = [
      { fullName: 'Kesar', contactNumber: '12345', reason: 'fix' },
      { fullName: 'x', reason: 'fix name' },
      { fullName: '<script>', reason: 'fix name' },
      { companyGstin: 'NOTAGSTIN', reason: 'fix gst' },
      { email: 'new@example.test', reason: 'change email' },
      { fullName: 'Kesar Naturals' }, // no reason
      { reason: 'nothing at all' },
    ];
    for (const body of bad) {
      const r = await call(edit, { params: { id }, body, staff: OWNER });
      assert.strictEqual(r.statusCode, 400, `${JSON.stringify(body)} -> ${JSON.stringify(r.body)}`);
    }
    const missing = await call(edit, { params: { id: crypto.randomUUID() }, body: { fullName: 'Nobody Here', reason: 'fix name' }, staff: OWNER });
    assert.strictEqual(missing.statusCode, 404);

    const ok = await call(edit, { params: { id }, body: { fullName: '  Kesar   Naturals ', contactNumber: '098765 43210', companyGstin: '27abcde1234f1z5', reason: 'Customer emailed corrections' }, staff: OWNER });
    assert.strictEqual(ok.statusCode, 200, JSON.stringify(ok.body));
    const row = await prisma.user.findUnique({ where: { id } });
    assert.strictEqual(row.fullName, 'Kesar Naturals');
    assert.strictEqual(row.contactNumber, '+919876543210', 'stored as E.164');
    assert.strictEqual(row.companyGstin, '27ABCDE1234F1Z5');
    const audit = await prisma.adminAuditLog.findFirst({ where: { customerId: id, action: 'customers:account_update' } });
    assert.ok(audit && audit.before.contactNumber === '+919000000001' && audit.after.contactNumber === '+919876543210', 'before/after recorded');
    const visible = await prisma.auditLog.findFirst({ where: { workspaceOwnerId: id } });
    assert.ok(visible && visible.actorUserId === 'Claritiy Support', 'customer sees a support entry');

    const cleared = await call(edit, { params: { id }, body: { companyGstin: '', reason: 'GST registration cancelled' }, staff: OWNER });
    assert.strictEqual(cleared.statusCode, 200);
    assert.strictEqual((await prisma.user.findUnique({ where: { id } })).companyGstin, null, 'empty GSTIN removes it');
    const { hasPermission } = require('../dist/admin/permissions');
    assert.ok(!hasPermission('finance', 'customers:edit'), 'finance cannot edit accounts');
  });

  console.log(`\nAdmin console sales/CRM: ${passed}/${total} passed`);
}

main()
  .catch((e) => { console.error(e); total++; })
  .finally(async () => {
    await prisma.geminiUsageEvent.deleteMany({ where: { refId: { startsWith: 's1-' } } }).catch(() => {});
    for (const id of users) {
      await prisma.invoice.deleteMany({ where: { userId: id } }).catch(() => {});
      await prisma.paymentTransaction.deleteMany({ where: { userId: id } }).catch(() => {});
      await prisma.auditLog.deleteMany({ where: { workspaceOwnerId: id } }).catch(() => {});
      await prisma.adminAuditLog.deleteMany({ where: { customerId: id } }).catch(() => {});
      await prisma.user.delete({ where: { id } }).catch(() => {});
    }
    await prisma.$disconnect();
    process.exit(passed === total ? 0 : 1);
  });
