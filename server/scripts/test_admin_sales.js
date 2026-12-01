require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Admin console: overview accuracy, account editing, payment records/analysis and the sales CRM
 * (2026-12-01) — production route handlers against the local TEST database.
 *
 *  S1  Overview shows the metered Gemini tokens of the last 30 days (it used to say "not tracked")
 *  S2  Account details (name, contact number, GSTIN): validated, normalised, audited; email locked
 *  S3  Payment records: one IST date-range/search filter for list, summary and CSV; exact totals,
 *      refunds, new vs repeat, months, plans, sources, GST, top customers; bad filters are 400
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

  await test('S3 payment records: IST range, search, exact summary, CSV with the same filter', async () => {
    // January 2020 in IST, far from any other test data. Boundaries: 00:30 IST on 1 Jan is in,
    // 01:30 IST on 1 Feb is out (both are the previous UTC day).
    const a = await newUser({ fullName: `Range Alpha ${RUN}` });
    const b = await newUser({ fullName: `Range Beta ${RUN}` });
    const pay = (userId, at, amount, extra = {}) => prisma.paymentTransaction.create({ data: { userId, orderId: `order_s3_${crypto.randomUUID()}`, paymentId: `pay_s3_${crypto.randomUUID()}`, planName: 'starter', amount, status: 'completed', source: 'self_serve', createdAt: new Date(at), ...extra } });
    const a1 = await pay(a, '2019-12-31T19:00:00Z', 800);
    await prisma.invoice.create({ data: { invoiceNumber: `CV-S3-${RUN}`, userId: a, paymentTransactionId: a1.id, amountInr: 800, subtotalInr: 677.97, gstAmountInr: 122.03, buyerName: 'Alpha', buyerEmail: 'a@example.test', planKey: 'starter', planName: 'starter', minutesCredited: 500 } });
    await pay(a, '2020-01-15T06:00:00Z', 10799, { planName: 'growth', status: 'refunded', refundedAmount: 10799, source: 'admin' });
    await pay(b, '2019-06-10T06:00:00Z', 3799, { planName: 'startup' }); // before the range: makes b a repeat customer
    await pay(b, '2020-01-20T06:00:00Z', 3799, { planName: 'Startup' }); // checkout stores "Startup": same plan
    await pay(b, '2020-01-31T20:00:00Z', 499, { planName: 'phone_number' }); // 1 Feb IST: outside

    const range = { from: '2020-01-01', to: '2020-01-31' };
    const s = await call(h('get', '/payments/summary'), { query: range, staff: OWNER });
    assert.strictEqual(s.statusCode, 200, JSON.stringify(s.body).slice(0, 400));
    const d = s.body.data;
    assert.deepStrictEqual(d.totals, { gross: 15398, refunded: 10799, net: 4599, count: 3, customers: 2, avg: 5132.67 });
    assert.deepStrictEqual([d.newCustomers.count, d.newCustomers.gross], [1, 800], 'only a1 is a first-ever payment');
    assert.deepStrictEqual([d.repeatCustomers.count, d.repeatCustomers.gross], [2, 14598]);
    assert.deepStrictEqual(d.byMonth.map((m) => [m.month, m.net]), [['2020-01', 4599]], 'IST months');
    assert.deepStrictEqual(d.byPlan.map((p) => [p.plan, p.gross]), [['growth', 10799], ['startup', 3799], ['starter', 800]]);
    assert.deepStrictEqual(d.bySource.map((p) => [p.source, p.gross]).sort(), [['admin', 10799], ['self_serve', 4599]]);
    assert.deepStrictEqual(d.gst, { invoices: 1, taxable: 677.97, gst: 122.03, gstOnRefunded: 0, paymentsWithoutInvoice: 2 });
    assert.deepStrictEqual(d.topCustomers.map((c) => [c.userId, c.net]), [[b, 3799], [a, 800]], 'ranked by net');
    assert.deepStrictEqual(d.range, range);

    const list = h('get', '/payments');
    const byEmail = await call(list, { query: { ...range, q: `Range Alpha ${RUN}`.toLowerCase() }, staff: OWNER });
    assert.strictEqual(byEmail.statusCode, 200);
    assert.deepStrictEqual(byEmail.body.data.map((p) => p.userId), [a, a], 'customer name search, case-insensitive');
    const byInvoice = await call(list, { query: { q: `cv-s3-${RUN}` }, staff: OWNER });
    assert.deepStrictEqual(byInvoice.body.data.map((p) => p.id), [a1.id], 'invoice number search');
    const byPlan = await call(list, { query: { ...range, plan: 'STARTUP' }, staff: OWNER });
    assert.strictEqual(byPlan.body.pagination.total, 1, 'plan filter ignores case');
    const recon = await call(list, { query: { ...range, source: 'reconciliation' }, staff: OWNER });
    assert.strictEqual(recon.statusCode, 200, 'every stored channel is a valid filter');
    const refunded = await call(list, { query: { ...range, status: 'refunded' }, staff: OWNER });
    assert.strictEqual(refunded.body.pagination.total, 1);
    const searched = await call(h('get', '/payments/summary'), { query: { ...range, q: `Range Beta ${RUN}` }, staff: OWNER });
    assert.strictEqual(searched.body.data.totals.gross, 3799, 'summary honours the search too');

    for (const bad of [{ from: '2020-02-31' }, { from: '2020-02-01', to: '2020-01-01' }, { status: 'stolen' }, { source: 'cash' }, { from: '01/01/2020' }]) {
      const r = await call(list, { query: bad, staff: OWNER });
      assert.strictEqual(r.statusCode, 400, `${JSON.stringify(bad)} -> ${r.statusCode}`);
      const r2 = await call(h('get', '/payments/summary'), { query: bad, staff: OWNER });
      assert.strictEqual(r2.statusCode, 400);
    }

    const csv = await call(h('get', '/exports/:type'), { params: { type: 'payments' }, query: range, staff: OWNER });
    assert.strictEqual(csv.statusCode, 200, String(csv.body).slice(0, 200));
    const lines = String(csv.body).replace(/^﻿/, '').split('\n');
    assert.ok(lines[0].startsWith('ID,PaymentId,PlanName,AmountINR,Status,Source,UserId,CreatedAt,DateIST,OrderId,CustomerEmail'), 'old columns first');
    const rows = lines.slice(1).filter((l) => l.includes('pay_s3_'));
    assert.strictEqual(rows.length, 3, 'export uses the same range');
    assert.ok(rows.some((l) => l.includes(`CV-S3-${RUN}`) && l.includes('122.03')), 'invoice and GST columns');

    const { hasPermission } = require('../dist/admin/permissions');
    assert.ok(hasPermission('finance', 'payments:analytics') && hasPermission('admin', 'payments:analytics'));
    assert.ok(!hasPermission('sales', 'payments:analytics') && !hasPermission('support', 'payments:analytics'), 'revenue analysis is not for sales/support');
  });

  console.log(`\nAdmin console sales/CRM: ${passed}/${total} passed`);
}

main()
  .catch((e) => { console.error(e); total++; })
  .finally(async () => {
    await prisma.geminiUsageEvent.deleteMany({ where: { refId: { startsWith: 's1-' } } }).catch(() => {});
    await prisma.adminAuditLog.deleteMany({ where: { staffId: OWNER.id } }).catch(() => {});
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
