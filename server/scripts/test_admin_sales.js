require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Admin console: overview accuracy, account editing, payment records/analysis and the sales CRM
 * (2026-12-01) — production route handlers against the local TEST database.
 *
 *  S1  Overview shows the metered Gemini tokens of the last 30 days (it used to say "not tracked")
 *  S2  Account details (name, contact number, GSTIN): validated, normalised, audited; email locked
 *  S3  Payment records: one IST date-range/search filter for list, summary and CSV; exact totals,
 *      refunds, new vs repeat, months, plans, sources, GST, top customers; bad filters are 400
 *  S4  CRM sync: new sign-ups (30 days) and open website leads appear once; old/admin/closed do not
 *  S5  CRM moves: timeline entry, stale move refused (409), Lost needs a reason, lead status follows
 *  S6  CRM facts: paying account → Won, plan ending in 10 days → Renewal, renewed → Won
 *  S7  Appointments: time window, only CRM staff can be assigned, only assignee/admin closes,
 *      reminders claimed once
 *  S8  Invoice requests: need a linked account and a real plan, server price, one open request,
 *      four-eyes approval, approver's discount cap (refusal leaves it pending), one link only,
 *      paid link → Won
 *  S9  Erasure and retention: account cards cannot be deleted; prospect card + its lead erased
 *      without personal data in the audit; 12-month purge of prospect cards only
 *  S10 Roles: sales move/remind/request but cannot approve or delete; finance approves; support none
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
/** Runs a route's final handler with a fake request/response (requireStaff is not part of it). */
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
const staffIds = [];
const prospectIds = [];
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
    const lines = String(csv.body).replace(/^\uFEFF/, '').split('\n');
    assert.ok(lines[0].startsWith('ID,PaymentId,PlanName,AmountINR,Status,Source,UserId,CreatedAt,DateIST,OrderId,CustomerEmail'), 'old columns first');
    const rows = lines.slice(1).filter((l) => l.includes('pay_s3_'));
    assert.strictEqual(rows.length, 3, 'export uses the same range');
    assert.ok(rows.some((l) => l.includes(`CV-S3-${RUN}`) && l.includes('122.03')), 'invoice and GST columns');

    const { hasPermission } = require('../dist/admin/permissions');
    assert.ok(hasPermission('finance', 'payments:analytics') && hasPermission('admin', 'payments:analytics'));
    assert.ok(!hasPermission('sales', 'payments:analytics') && !hasPermission('support', 'payments:analytics'), 'revenue analysis is not for sales/support');
  });

  // ── Sales CRM ────────────────────────────────
  const crm = require('../dist/admin/crm');
  const { adminCrmRouter } = require('../dist/routes/adminCrm');
  const { BillingService } = require('../dist/services/BillingService');
  const DAY = 86400000;
  const staffRow = async (role) => {
    const row = await prisma.staffUser.create({ data: { email: `${role}-${RUN}-${crypto.randomUUID().slice(0, 4)}@claritiy-test.co.in`, name: `${role} ${RUN}`, role, status: 'active', createdBy: 'test' } });
    staffIds.push(row.id);
    return { id: row.id, email: row.email, name: row.name, role, status: 'active' };
  };
  const SALES = await staffRow('sales');
  const SALES2 = await staffRow('sales');
  const ADMIN = await staffRow('admin');
  const FINANCE = await staffRow('finance');
  const SUPPORT = await staffRow('support');
  const ctx = (staff) => ({ staff, ip: '127.0.0.1', userAgent: 'test', requestId: `req-${RUN}` });
  const dealOf = (userId) => prisma.crmDeal.findUnique({ where: { userId } });
  const rejects = async (p, status, code) => {
    try { await p; } catch (err) {
      assert.strictEqual(err.status, status, `${err.code}: ${err.message}`);
      if (code) assert.strictEqual(err.code, code, err.message);
      return err;
    }
    assert.fail(`expected a ${status} refusal`);
  };
  const lead = (extra = {}) => prisma.siteChatLead.create({ data: { name: 'Ravi Kulkarni', email: `lead-${RUN}-${crypto.randomUUID().slice(0, 4)}@lead.example.test`, phone: '+919000000901', company: `Kulkarni Motors ${RUN}`, message: 'Wants a demo.', preferredTime: '10 am to 1 pm', consentText: 'I agree to be contacted.', consentVersion: 'test', consentAt: new Date(), ...extra } });

  await test('S4 sync adds new sign-ups and open website leads exactly once', async () => {
    const fresh = await newUser({ accountType: 'free', createdAt: new Date(Date.now() - 2 * DAY), fullName: `Fresh Signup ${RUN}` });
    const paying = await newUser({ accountType: 'professional', planExpiresAt: new Date(Date.now() + 25 * DAY), createdAt: new Date(Date.now() - DAY) });
    const old = await newUser({ accountType: 'free', createdAt: new Date(Date.now() - 40 * DAY) });
    const admin = await newUser({ accountType: 'admin', createdAt: new Date() });
    const open = await lead();
    const closed = await lead({ status: 'closed' });
    await crm.syncBoard({ force: true });
    await crm.syncBoard({ force: true });
    const f = await dealOf(fresh);
    assert.ok(f && f.stage === 'signup' && f.source === 'signup' && f.title === `Fresh Signup ${RUN}`, JSON.stringify(f));
    assert.strictEqual((await dealOf(paying)).stage, 'won', 'already paying → Won');
    assert.strictEqual(await dealOf(old), null, 'older than 30 days: not added');
    assert.strictEqual(await dealOf(admin), null, 'the platform admin account is not a prospect');
    const l = await prisma.crmDeal.findMany({ where: { siteLeadId: open.id } });
    assert.strictEqual(l.length, 1, 'one card per lead');
    assert.deepStrictEqual([l[0].stage, l[0].source, l[0].phone, l[0].contactName], ['lead', 'website_lead', '+919000000901', 'Ravi Kulkarni']);
    const firstNote = await prisma.crmActivity.findFirst({ where: { dealId: l[0].id, type: 'created' } });
    assert.ok(firstNote.body.includes('10 am to 1 pm'), 'best time to call carried over');
    assert.strictEqual(await prisma.crmDeal.count({ where: { siteLeadId: closed.id } }), 0, 'closed lead: not added');
    assert.strictEqual(await prisma.crmDeal.count({ where: { userId: fresh } }), 1, 'second sync adds nothing');
  });

  await test('S5 moving cards: timeline, stale move refused, Lost needs a reason, lead status follows', async () => {
    const open = await lead();
    await crm.syncBoard({ force: true });
    const d = await prisma.crmDeal.findUnique({ where: { siteLeadId: open.id } });
    await rejects(crm.moveDeal(d.id, { stage: 'nowhere' }, ctx(SALES)), 400);
    await crm.moveDeal(d.id, { stage: 'demo', fromStage: 'lead', note: 'Booked for Friday' }, ctx(SALES));
    assert.strictEqual((await prisma.siteChatLead.findUnique({ where: { id: open.id } })).status, 'contacted');
    const move = await prisma.crmActivity.findFirst({ where: { dealId: d.id, type: 'stage' }, orderBy: { createdAt: 'desc' } });
    assert.deepStrictEqual([move.fromStage, move.toStage, move.staffId, move.body], ['lead', 'demo', SALES.id, 'Booked for Friday']);
    await rejects(crm.moveDeal(d.id, { stage: 'follow_up', fromStage: 'lead' }, ctx(SALES2)), 409, 'STAGE_CHANGED');
    await rejects(crm.moveDeal(d.id, { stage: 'lost' }, ctx(SALES)), 400);
    await crm.moveDeal(d.id, { stage: 'lost', lostReason: 'Chose to wait until April' }, ctx(SALES));
    const after = await prisma.crmDeal.findUnique({ where: { id: d.id } });
    assert.deepStrictEqual([after.stage, after.lostReason], ['lost', 'Chose to wait until April']);
    assert.strictEqual((await prisma.siteChatLead.findUnique({ where: { id: open.id } })).status, 'closed');
    await rejects(crm.addNote(d.id, { body: '<script>x</script>' }, ctx(SALES)), 400);
    const n = await crm.addNote(d.id, { body: 'Call again after the budget meeting.\nAsk for Priya.' }, ctx(SALES));
    assert.ok(n.body.includes('\n'), 'notes keep line breaks');
  });

  await test('S6 facts move cards: paying → Won, plan ending → Renewal, renewed → Won', async () => {
    const u = await newUser({ accountType: 'free', createdAt: new Date(Date.now() - DAY) });
    await crm.syncBoard({ force: true });
    assert.strictEqual((await dealOf(u)).stage, 'signup');
    await prisma.user.update({ where: { id: u }, data: { accountType: 'starter', planExpiresAt: new Date(Date.now() + 25 * DAY) } });
    await crm.syncBoard({ force: true });
    assert.strictEqual((await dealOf(u)).stage, 'won');
    const ends = new Date(Date.now() + 5 * DAY);
    await prisma.user.update({ where: { id: u }, data: { planExpiresAt: ends } });
    await crm.syncBoard({ force: true });
    const r = await dealOf(u);
    assert.strictEqual(r.stage, 'renewal');
    assert.strictEqual(r.renewalDueAt.getTime(), ends.getTime());
    await prisma.user.update({ where: { id: u }, data: { planExpiresAt: new Date(Date.now() + 35 * DAY) } });
    await crm.syncBoard({ force: true });
    const w = await dealOf(u);
    assert.deepStrictEqual([w.stage, w.renewalDueAt], ['won', null]);
    const system = await prisma.crmActivity.findMany({ where: { dealId: w.id, type: 'system' }, orderBy: { createdAt: 'asc' } });
    assert.deepStrictEqual(system.map((a) => a.toStage), ['won', 'renewal', 'won'], 'each automatic move is on the timeline');
  });

  await test('S7 appointments: window, assignable staff, who may close, reminders claimed once', async () => {
    const d = await crm.createDeal({ title: `Nair Hospitals ${RUN}`, phone: '98765 43210', email: 'Priya@Nair.example.test' }, ctx(SALES));
    assert.deepStrictEqual([d.stage, d.phone, d.email, d.ownerStaffId], ['lead', '+919876543210', 'priya@nair.example.test', SALES.id]);
    prospectIds.push(d.id);
    await rejects(crm.createAppointment(d.id, { dueAt: new Date(Date.now() - DAY).toISOString() }, ctx(SALES)), 400);
    await rejects(crm.createAppointment(d.id, { dueAt: 'tomorrow' }, ctx(SALES)), 400);
    await rejects(crm.createAppointment(d.id, { kind: 'party', dueAt: new Date(Date.now() + DAY).toISOString() }, ctx(SALES)), 400);
    await rejects(crm.createAppointment(d.id, { dueAt: new Date(Date.now() + DAY).toISOString(), staffId: SUPPORT.id }, ctx(SALES)), 400);
    const soon = await crm.createAppointment(d.id, { kind: 'demo', dueAt: new Date(Date.now() + 10 * 60000).toISOString(), staffId: SALES2.id, note: 'Bring pricing' }, ctx(SALES));
    assert.strictEqual(soon.staffId, SALES2.id);
    const mine = await crm.myAppointments(SALES2.id);
    assert.ok(mine.some((a) => a.id === soon.id && a.deal.title === `Nair Hospitals ${RUN}`));
    const stats = await crm.crmStats(SALES2.id);
    assert.ok(stats.myAppointmentsToday >= 0 && typeof stats.openDeals === 'number');
    await crm.sendDueReminders();
    const claimed = await prisma.crmAppointment.findUnique({ where: { id: soon.id } });
    assert.ok(claimed.remindedAt, 'due within 30 min: claimed (no email key in tests, the console still shows it)');
    await crm.sendDueReminders();
    assert.strictEqual((await prisma.crmAppointment.findUnique({ where: { id: soon.id } })).remindedAt.getTime(), claimed.remindedAt.getTime(), 'claimed once');
    await rejects(crm.setAppointmentDone(soon.id, true, ctx(SALES)), 403);
    await crm.setAppointmentDone(soon.id, true, ctx(SALES2));
    assert.ok((await prisma.crmAppointment.findUnique({ where: { id: soon.id } })).doneAt);
    await crm.setAppointmentDone(soon.id, false, ctx(ADMIN));
    assert.strictEqual((await prisma.crmAppointment.findUnique({ where: { id: soon.id } })).doneAt, null, 'admin may reopen');
  });

  await test('S8 invoice requests: account + plan, server price, four eyes, cap, one link, paid → Won', async () => {
    const gw = { links: [] };
    BillingService.setRazorpayClientForTests({
      orders: { create: async (o) => ({ id: `order_${crypto.randomUUID().slice(0, 8)}`, ...o }), fetch: async () => ({}) },
      payments: { fetch: async () => ({}), refund: async () => ({ id: 'rfnd_x' }) },
      paymentLink: {
        create: async (o) => { const id = `plink_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`; gw.links.push({ id, ...o }); return { id, short_url: `https://rzp.io/i/${id.slice(6, 14)}`, status: 'created', ...o }; },
        cancel: async (id) => ({ id, status: 'cancelled' }),
      },
    });
    const prospect = await crm.createDeal({ title: `No Account Yet ${RUN}` }, ctx(SALES));
    prospectIds.push(prospect.id);
    await rejects(crm.requestInvoice(prospect.id, { planKey: 'growth', idempotencyKey: `k-${crypto.randomUUID()}` }, ctx(SALES)), 409, 'NO_ACCOUNT');

    const u = await newUser({ accountType: 'free', createdAt: new Date(Date.now() - DAY) });
    await crm.syncBoard({ force: true });
    const d = await dealOf(u);
    await rejects(crm.requestInvoice(d.id, { planKey: 'growth' }, ctx(SALES)), 400); // no request key
    await rejects(crm.requestInvoice(d.id, { planKey: 'imaginary', idempotencyKey: `k-${crypto.randomUUID()}` }, ctx(SALES)), 400, 'PLAN_UNKNOWN');
    const key = `k-${crypto.randomUUID()}`;
    const r1 = await crm.requestInvoice(d.id, { planKey: 'Growth', discountPercent: 10, idempotencyKey: key, amountInr: 1 }, ctx(SALES));
    const again = await crm.requestInvoice(d.id, { planKey: 'Growth', discountPercent: 10, idempotencyKey: key }, ctx(SALES));
    assert.strictEqual(again.id, r1.id, 'double click: same request');
    await rejects(crm.requestInvoice(d.id, { planKey: 'starter', idempotencyKey: `k-${crypto.randomUUID()}` }, ctx(SALES2)), 409, 'REQUEST_OPEN');
    assert.strictEqual((await dealOf(u)).stage, 'invoice', 'request moves the card to Invoice');
    const listed = (await crm.listInvoiceRequests({ status: 'pending' })).find((x) => x.id === r1.id);
    assert.strictEqual(listed.amountInr, Math.round(10799 * 0.9), 'price from the plan, never from the request body');

    await rejects(crm.decideInvoiceRequest(r1.id, { decision: 'approve' }, ctx(FINANCE)), 403, 'OVER_DISCOUNT_CAP');
    assert.strictEqual((await prisma.crmInvoiceRequest.findUnique({ where: { id: r1.id } })).status, 'pending', 'a refused approval leaves it pending');
    assert.strictEqual(gw.links.length, 0);
    const approved = await crm.decideInvoiceRequest(r1.id, { decision: 'approve', expiresInDays: 5 }, ctx(ADMIN));
    assert.strictEqual(approved.status, 'approved');
    assert.strictEqual(gw.links.length, 1);
    assert.strictEqual(gw.links[0].amount, Math.round(10799 * 0.9) * 100, 'gateway amount in paise from the server price');
    assert.strictEqual(gw.links[0].notes.userId, u);
    await rejects(crm.decideInvoiceRequest(r1.id, { decision: 'approve' }, ctx(ADMIN)), 409, 'ALREADY_DECIDED');
    assert.strictEqual(gw.links.length, 1, 'never a second link');

    // Four-eyes: an admin cannot approve their own request; the owner can.
    await prisma.crmDeal.update({ where: { id: d.id }, data: { stage: 'follow_up' } });
    const own = await crm.requestInvoice(d.id, { planKey: 'starter', idempotencyKey: `k-${crypto.randomUUID()}` }, ctx(ADMIN));
    await rejects(crm.decideInvoiceRequest(own.id, { decision: 'approve' }, ctx(ADMIN)), 403, 'OWN_REQUEST');
    await rejects(crm.decideInvoiceRequest(own.id, { decision: 'reject', note: 'x' }, ctx(FINANCE)), 400);
    const rej = await crm.decideInvoiceRequest(own.id, { decision: 'reject', note: 'Customer asked to wait' }, ctx(FINANCE));
    assert.strictEqual(rej.status, 'rejected');

    // The approved link is paid → the next sync wins the card.
    await prisma.crmDeal.update({ where: { id: d.id }, data: { stage: 'invoice' } });
    await prisma.paymentLink.update({ where: { id: approved.paymentLinkId }, data: { status: 'paid' } });
    await crm.syncBoard({ force: true });
    assert.strictEqual((await dealOf(u)).stage, 'won');
    BillingService.setRazorpayClientForTests(null);
  });

  await test('S9 erasure and retention: prospect card and its lead go together; account cards stay', async () => {
    const u = await newUser({ accountType: 'free', createdAt: new Date() });
    await crm.syncBoard({ force: true });
    const acct = await dealOf(u);
    await rejects(crm.deleteDeal(acct.id, 'customer asked', ctx(ADMIN)), 409, 'ACCOUNT_CARD');
    const open = await lead();
    await crm.syncBoard({ force: true });
    const card = await prisma.crmDeal.findUnique({ where: { siteLeadId: open.id } });
    const crmDelete = handlerOf(adminCrmRouter, 'delete', '/deals/:id');
    const noReason = await call(crmDelete, { params: { id: card.id }, body: {}, staff: ADMIN });
    assert.strictEqual(noReason.statusCode, 400);
    const ok = await call(crmDelete, { params: { id: card.id }, body: { reason: 'Erasure request by email' }, staff: ADMIN });
    assert.strictEqual(ok.statusCode, 200, JSON.stringify(ok.body));
    assert.strictEqual(await prisma.crmDeal.count({ where: { id: card.id } }), 0);
    assert.strictEqual(await prisma.siteChatLead.count({ where: { id: open.id } }), 0, 'the website lead is erased too');
    const audit = await prisma.adminAuditLog.findFirst({ where: { action: 'crm:deal_delete', targetId: card.id } });
    assert.ok(audit && !JSON.stringify(audit).includes('Ravi') && !JSON.stringify(audit).includes('9000000901'), 'audit keeps no personal data');

    // Erasing the lead from Website leads also erases its prospect card.
    const open2 = await lead();
    await crm.syncBoard({ force: true });
    const card2 = await prisma.crmDeal.findUnique({ where: { siteLeadId: open2.id } });
    const { deleteLead } = require('../dist/services/siteChat/SiteChatLeads');
    await deleteLead(open2.id, { ...ctx(ADMIN), reason: 'Erasure request' });
    assert.strictEqual(await prisma.crmDeal.count({ where: { id: card2.id } }), 0);

    // 12-month retention: prospect cards only.
    const stale = await crm.createDeal({ title: `Stale Prospect ${RUN}` }, ctx(SALES));
    prospectIds.push(stale.id);
    await prisma.$executeRaw`UPDATE crm_deals SET updated_at = now() - interval '400 days' WHERE id IN (${stale.id}, ${acct.id})`;
    await crm.purgeExpiredCrmDeals();
    assert.strictEqual(await prisma.crmDeal.count({ where: { id: stale.id } }), 0, 'old prospect card purged');
    assert.strictEqual(await prisma.crmDeal.count({ where: { id: acct.id } }), 1, 'account card kept');
  });

  await test('S10 roles: sales work the board but cannot approve or delete; support has no CRM', async () => {
    const { hasPermission } = require('../dist/admin/permissions');
    const can = (role, p) => hasPermission(role, p);
    assert.ok(can('sales', 'crm:view') && can('sales', 'crm:edit'));
    assert.ok(!can('sales', 'crm:invoice_approve') && !can('sales', 'crm:delete'));
    assert.ok(can('finance', 'crm:view') && can('finance', 'crm:invoice_approve') && !can('finance', 'crm:edit'));
    assert.ok(can('admin', 'crm:delete') && can('owner', 'crm:delete'));
    assert.ok(!can('support', 'crm:view') && !can('support', 'crm:edit'));
    // Every CRM route is behind requireStaff (more than one handler on each route).
    for (const layer of adminCrmRouter.stack.filter((l) => l.route)) {
      assert.ok(layer.route.stack.length >= 2, `${Object.keys(layer.route.methods)} ${layer.route.path} has no permission gate`);
    }
    // The API contract test must see nested routers (Express 5 layers carry no path).
    const { buildRouteTable } = require('./lib/routeTable.cjs');
    const table = buildRouteTable().map((r) => `${r.method} ${r.path}`);
    for (const r of ['GET /api/v2/admin/crm/board', 'POST /api/v2/admin/crm/deals/:id/move', 'POST /api/v2/admin/crm/invoice-requests/:id/decision']) {
      assert.ok(table.includes(r), `route table misses ${r}`);
    }
    const listBad = await call(handlerOf(adminCrmRouter, 'get', '/invoice-requests'), { query: { status: 'stolen' }, staff: FINANCE });
    assert.strictEqual(listBad.statusCode, 400);
    const unknown = await call(handlerOf(adminCrmRouter, 'get', '/deals/:id'), { params: { id: 'not-a-uuid' }, staff: SALES });
    assert.strictEqual(unknown.statusCode, 404);
    const board = await call(handlerOf(adminCrmRouter, 'get', '/board'), { query: {}, staff: SALES });
    assert.strictEqual(board.statusCode, 200);
    assert.deepStrictEqual(board.body.data.map((c) => c.stage), ['signup', 'lead', 'demo', 'follow_up', 'invoice', 'won', 'lost', 'renewal']);
  });

  console.log(`\nAdmin console sales/CRM: ${passed}/${total} passed`);
}

main()
  .catch((e) => { console.error(e); total++; })
  .finally(async () => {
    await prisma.geminiUsageEvent.deleteMany({ where: { refId: { startsWith: 's1-' } } }).catch(() => {});
    await prisma.adminAuditLog.deleteMany({ where: { staffId: { in: [OWNER.id, ...staffIds] } } }).catch(() => {});
    await prisma.crmDeal.deleteMany({ where: { id: { in: prospectIds } } }).catch(() => {});
    await prisma.crmDeal.deleteMany({ where: { siteLeadId: { not: null }, email: { endsWith: '@lead.example.test' }, userId: null } }).catch(() => {});
    await prisma.siteChatLead.deleteMany({ where: { email: { startsWith: `lead-${RUN}-` } } }).catch(() => {});
    await prisma.paymentLink.deleteMany({ where: { userId: { in: users } } }).catch(() => {});
    await prisma.staffUser.deleteMany({ where: { id: { in: staffIds } } }).catch(() => {});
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
