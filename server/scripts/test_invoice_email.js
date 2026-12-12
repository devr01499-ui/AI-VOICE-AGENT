require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Invoice emailed after every website payment, recorded for the admin console (owner 2026-12-12,
 * docs/INVOICING.md). Production code against the local TEST database; only the Razorpay client and
 * the email transport are replaced (their own test seams).
 *
 *  E1  Plan bought in the billing section: minutes credited, invoice issued with seller snapshot and
 *      payment reference, emailed once to the customer with the PDF; a repeat confirm sends nothing
 *  E2  Phone number bought: the payment gets an invoice too ("Phone number", no minutes), emailed once
 *  E3  Email provider down: the payment still completes; the failure is recorded on the invoice and
 *      the reconcile job sends it later, once
 *  E4  Email not configured: failure recorded, reconcile keeps the tries for later
 *  E5  Two sends at the same moment: one email
 *  E6  Admin console: list shows the email status; Resend emails (audited), refuses bad input;
 *      invoices issued before this change are never emailed by the job
 *  E7  Migration backfill: old invoices become not_sent; schema-sync runs the same SQL
 *
 * Run: npm run test:invoice-email   (part of npm run test:security)
 */
process.env.RAZORPAY_KEY_ID = 'rzp_test_fake_key_for_tests';
process.env.RAZORPAY_KEY_SECRET = 'test_only_checkout_secret';
delete process.env.RESEND_API_KEY;

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { prisma } = require('../dist/lib/prisma');
const { BillingService } = require('../dist/services/BillingService');
const { fulfillPlanPurchase } = require('../dist/services/PlanFulfillmentService');
const ies = require('../dist/services/InvoiceEmailService');
const email = require('../dist/admin/invoicing/email');
const pfm = require('../dist/admin/invoicing/proforma');
const { adminInvoicingRouter } = require('../dist/routes/adminInvoicing');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}
async function waitFor(cond, what, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await cond()) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error(`timed out waiting for: ${what}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Fake Razorpay gateway (BillingService's own seam).
const gw = { orders: new Map(), payments: new Map() };
BillingService.setRazorpayClientForTests({
  orders: {
    create: async (o) => { const id = `order_${crypto.randomBytes(7).toString('hex')}`; const order = { id, ...o, notes: o.notes || [] }; gw.orders.set(id, order); return order; },
    fetch: async (id) => { const o = gw.orders.get(id); if (!o) throw new Error('not found'); return o; },
  },
  payments: { fetch: async (id) => { const p = gw.payments.get(id); if (!p) throw new Error('not found'); return p; }, all: async () => ({ items: [] }) },
});
const sign = (o, p) => crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(`${o}|${p}`).digest('hex');
function pay(order) {
  const id = `pay_${crypto.randomBytes(7).toString('hex')}`;
  gw.payments.set(id, { id, order_id: order.id, amount: order.amount, currency: 'INR', status: 'captured', notes: [], created_at: Math.floor(Date.now() / 1000) });
  return { orderId: order.id, paymentId: id, signature: sign(order.id, id) };
}

// Email transport (email.ts's own seam).
let mails = [];
let mode = 'ok';
const transport = async (m) => {
  if (mode === 'down') throw new Error('provider down');
  if (mode === 'slow') await sleep(600);
  mails.push(m);
};
email.setInvoiceEmailTransportForTests(transport);

function handlerOf(router, method, p) {
  const layer = router.stack.find((l) => l.route && l.route.path === p && l.route.methods[method]);
  if (!layer) throw new Error(`route ${method.toUpperCase()} ${p} not found`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}
function call(fn, { params = {}, query = {}, body = {}, staff } = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {} };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; resolve(res); return res; };
    res.send = (b) => { res.body = b; resolve(res); return res; };
    res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
    Promise.resolve(fn({ params, query, body, headers: {}, ip: '127.0.0.1', get: () => 'test-agent', staff }, res, (e) => resolve({ statusCode: 'next', body: String(e) })))
      .catch((e) => resolve({ statusCode: 'threw', body: String(e && e.stack || e) }));
  });
}

async function main() {
  console.log('\n--- INVOICE EMAIL AFTER PAYMENT ---');
  const RUN = crypto.randomUUID().slice(0, 8);
  const userIds = [];
  const staffIds = [];
  const newUser = async () => {
    const id = crypto.randomUUID();
    await prisma.user.create({ data: { id, email: `ie-${id.slice(0, 8)}@claritiy-test.co.in`, fullName: `Buyer ${id.slice(0, 4)}`, passwordHash: 'x', accountType: 'free', callingBalanceMinutes: 0, minutesRemainingSeconds: 0 } });
    userIds.push(id);
    return id;
  };
  const invoicesOf = (userId) => prisma.invoice.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
  const mailsTo = (addr) => mails.filter((m) => m.to === addr);
  const billing = () => new BillingService();

  try {
    await test('E1 plan bought in billing: minutes credited, invoice emailed once with the PDF, repeat sends nothing', async () => {
      const u = await newUser();
      const user = await prisma.user.findUnique({ where: { id: u } });
      const p = pay(await billing().createPlanPurchaseOrder('Starter', u));
      const r = await billing().processPlanPurchase({ userId: u, ...p });
      assert.strictEqual(r.alreadyActive, false);
      assert.ok((await prisma.user.findUnique({ where: { id: u } })).minutesRemainingSeconds > 0, 'minutes credited');
      const [inv] = await invoicesOf(u);
      assert.ok(inv, 'invoice issued');
      assert.strictEqual(inv.paymentMethod, 'razorpay');
      assert.strictEqual(inv.paymentReference, p.paymentId, 'payment id printed as reference');
      assert.ok(inv.sellerSnapshot && typeof inv.sellerSnapshot === 'object', 'seller details frozen on the invoice');
      await waitFor(async () => (await prisma.invoice.findUnique({ where: { id: inv.id } })).emailStatus === 'sent', 'invoice emailed');
      const after = await prisma.invoice.findUnique({ where: { id: inv.id } });
      assert.ok(after.emailedAt instanceof Date);
      assert.strictEqual(after.emailAttempts, 1);
      const sent = mailsTo(user.email);
      assert.strictEqual(sent.length, 1, 'one email');
      assert.ok(sent[0].subject.includes(inv.invoiceNumber) && /payment received/i.test(sent[0].subject), sent[0].subject);
      assert.ok(/Starter plan/.test(sent[0].text), 'says what was bought');
      assert.strictEqual(sent[0].attachments[0].filename, `${inv.invoiceNumber}.pdf`);
      assert.strictEqual(sent[0].attachments[0].content.slice(0, 4).toString(), '%PDF', 'a real PDF');
      // The browser confirms again (or the webhook arrives): no second invoice, no second email.
      const again = await billing().processPlanPurchase({ userId: u, ...p });
      assert.strictEqual(again.alreadyActive, true);
      await sleep(400);
      assert.strictEqual((await invoicesOf(u)).length, 1);
      assert.strictEqual(mailsTo(user.email).length, 1, 'still one email');
    });

    await test('E2 phone number bought: the payment gets an invoice ("Phone number", no minutes), emailed once', async () => {
      const u = await newUser();
      const user = await prisma.user.findUnique({ where: { id: u } });
      const p = pay(await billing().createNumberPurchaseOrder(u, 499, { provider: 'vobiz', numberRef: 'num_ie' }));
      const r = await billing().redeemNumberPayment({ userId: u, ...p, numberRef: 'num_ie' });
      assert.strictEqual(r.alreadyRedeemed, false);
      const invs = await invoicesOf(u);
      assert.strictEqual(invs.length, 1, 'one invoice for the number payment');
      const inv = invs[0];
      assert.strictEqual(inv.planKey, 'phone_number');
      assert.strictEqual(inv.minutesCredited, 0);
      assert.strictEqual(Number(inv.amountInr), r.amountInr);
      assert.strictEqual(inv.lines[0].description, 'Phone number');
      const ptx = await prisma.paymentTransaction.findUnique({ where: { paymentId: p.paymentId } });
      assert.strictEqual(inv.paymentTransactionId, ptx.id);
      assert.strictEqual(ptx.invoiceNo, inv.invoiceNumber, 'payment record points at its invoice');
      await waitFor(async () => (await prisma.invoice.findUnique({ where: { id: inv.id } })).emailStatus === 'sent', 'number invoice emailed');
      assert.strictEqual(mailsTo(user.email).length, 1);
      assert.ok(/phone number/i.test(mailsTo(user.email)[0].text));
      const retry = await billing().redeemNumberPayment({ userId: u, ...p, numberRef: 'num_ie' });
      assert.strictEqual(retry.alreadyRedeemed, true);
      await sleep(300);
      assert.strictEqual((await invoicesOf(u)).length, 1, 'retry issues no second invoice');
      assert.strictEqual(mailsTo(user.email).length, 1, 'retry sends no second email');
    });

    await test('E3 email provider down: payment completes, failure recorded, reconcile sends it later, once', async () => {
      const u = await newUser();
      const user = await prisma.user.findUnique({ where: { id: u } });
      mode = 'down';
      const res = await fulfillPlanPurchase({ userId: u, orderId: `order_ie3_${RUN}`, paymentId: `pay_ie3_${RUN}`, planKey: 'starter', source: 'self_serve' });
      assert.strictEqual(res.success, true, 'payment fulfilled even though email is down');
      const id = res.invoice.id;
      await waitFor(async () => (await prisma.invoice.findUnique({ where: { id } })).emailStatus === 'failed', 'failure recorded');
      const failed = await prisma.invoice.findUnique({ where: { id } });
      assert.strictEqual(failed.emailedAt, null);
      assert.ok(failed.emailError && failed.emailError.length > 5, 'reason shown to staff');
      assert.strictEqual(failed.emailAttempts, 1);
      assert.strictEqual(mailsTo(user.email).length, 0);
      mode = 'ok';
      // Too new for the job (it leaves 2 minutes to the first send).
      let run = await ies.emailPendingInvoices();
      assert.ok(!(await prisma.invoice.findUnique({ where: { id } })).emailedAt, 'not retried within 2 minutes');
      run = await ies.emailPendingInvoices(Date.now() + 3 * 60 * 1000);
      assert.ok(run.sent >= 1, JSON.stringify(run));
      const ok = await prisma.invoice.findUnique({ where: { id } });
      assert.strictEqual(ok.emailStatus, 'sent');
      assert.strictEqual(ok.emailError, null);
      assert.strictEqual(mailsTo(user.email).length, 1);
      await ies.emailPendingInvoices(Date.now() + 3 * 60 * 1000);
      assert.strictEqual(mailsTo(user.email).length, 1, 'never sent twice');
    });

    await test('E4 email not configured: failure recorded on the invoice, reconcile keeps its tries for later', async () => {
      const u = await newUser();
      email.setInvoiceEmailTransportForTests(null);
      try {
        const res = await fulfillPlanPurchase({ userId: u, orderId: `order_ie4_${RUN}`, paymentId: `pay_ie4_${RUN}`, planKey: 'starter', source: 'self_serve' });
        const id = res.invoice.id;
        await waitFor(async () => (await prisma.invoice.findUnique({ where: { id } })).emailStatus === 'failed', 'failure recorded');
        assert.ok(/not configured/i.test((await prisma.invoice.findUnique({ where: { id } })).emailError));
        const run = await ies.emailPendingInvoices(Date.now() + 3 * 60 * 1000);
        assert.deepStrictEqual(run, { checked: 0, sent: 0, failed: 0 }, 'no tries used up while email is off');
        assert.strictEqual((await prisma.invoice.findUnique({ where: { id } })).emailAttempts, 1);
      } finally {
        email.setInvoiceEmailTransportForTests(transport);
      }
      // Once configured, the job sends it.
      const run = await ies.emailPendingInvoices(Date.now() + 3 * 60 * 1000);
      assert.ok(run.sent >= 1);
    });

    await test('E5 two sends at the same moment send one email', async () => {
      const u = await newUser();
      const user = await prisma.user.findUnique({ where: { id: u } });
      mode = 'down';
      const res = await fulfillPlanPurchase({ userId: u, orderId: `order_ie5_${RUN}`, paymentId: `pay_ie5_${RUN}`, planKey: 'starter', source: 'self_serve' });
      await waitFor(async () => (await prisma.invoice.findUnique({ where: { id: res.invoice.id } })).emailStatus === 'failed', 'first try failed');
      mode = 'slow';
      const [a, b] = await Promise.all([ies.emailInvoice(res.invoice.id), ies.emailInvoice(res.invoice.id)]);
      mode = 'ok';
      assert.deepStrictEqual([a.outcome, b.outcome].sort(), ['busy', 'sent']);
      assert.strictEqual(mailsTo(user.email).length, 1);
      assert.strictEqual((await ies.emailInvoice(res.invoice.id)).outcome, 'already_sent');
    });

    await test('E6 admin console: status listed, Resend emails and is audited, bad input refused, old invoices never auto-emailed', async () => {
      const staff = await prisma.staffUser.create({ data: { email: `ie-admin-${RUN}@claritiy-test.co.in`, name: `admin ${RUN}`, role: 'admin', status: 'active', createdBy: 'test' } });
      staffIds.push(staff.id);
      const STAFF = { id: staff.id, email: staff.email, name: staff.name, role: 'admin', status: 'active' };
      const u = await newUser();
      const user = await prisma.user.findUnique({ where: { id: u } });
      // An invoice issued before automatic emailing (what the migration marks not_sent).
      const ptx = await prisma.paymentTransaction.create({ data: { userId: u, orderId: `order_old_${RUN}`, paymentId: `pay_old_${RUN}`, planName: 'Starter', amount: 499, currency: 'INR', status: 'completed', source: 'self_serve' } });
      const old = await prisma.invoice.create({ data: { invoiceNumber: `CLR-OLD-${RUN}`, userId: u, paymentTransactionId: ptx.id, amountInr: 499, gstRate: 0, gstAmountInr: 0, subtotalInr: 499, buyerName: user.fullName, buyerEmail: user.email, planKey: 'starter', planName: 'Starter', minutesCredited: 100, emailStatus: 'not_sent', createdAt: new Date(Date.now() - 3600 * 1000) } });
      await ies.emailPendingInvoices(Date.now() + 3 * 60 * 1000);
      assert.strictEqual(mailsTo(user.email).length, 0, 'an old invoice is never emailed by the job');

      const list = await call(handlerOf(adminInvoicingRouter, 'get', '/tax-invoices'), { query: { q: old.invoiceNumber }, staff: STAFF });
      assert.strictEqual(list.statusCode, 200);
      const row = list.body.data.rows.find((x) => x.id === old.id);
      assert.ok(row && row.emailStatus === 'not_sent' && row.emailedAt === null && row.planName === 'Starter', JSON.stringify(row));

      const resend = handlerOf(adminInvoicingRouter, 'post', '/tax-invoices/:id/email');
      const okRes = await call(resend, { params: { id: old.id }, body: {}, staff: STAFF });
      assert.strictEqual(okRes.statusCode, 200, JSON.stringify(okRes.body));
      assert.strictEqual(okRes.body.data.emailStatus, 'sent');
      assert.strictEqual(mailsTo(user.email).length, 1, 'emailed to the buyer');
      const audit = await prisma.adminAuditLog.findFirst({ where: { action: 'invoices:tax_invoice_email', targetId: old.id } });
      assert.ok(audit && audit.staffId === staff.id && audit.customerId === u, 'audited');
      // Resend to another address (e.g. the customer's accounts team).
      const other = `accounts-${RUN}@claritiy-test.co.in`;
      const toOther = await call(resend, { params: { id: old.id }, body: { email: other.toUpperCase() }, staff: STAFF });
      assert.strictEqual(toOther.statusCode, 200);
      assert.strictEqual(mailsTo(other).length, 1);
      // Refusals.
      assert.strictEqual((await call(resend, { params: { id: old.id }, body: { email: 'not-an-email' }, staff: STAFF })).statusCode, 400);
      assert.strictEqual((await call(resend, { params: { id: 'nope' }, body: {}, staff: STAFF })).statusCode, 404);
      assert.strictEqual((await call(resend, { params: { id: crypto.randomUUID() }, body: {}, staff: STAFF })).statusCode, 404);
      mode = 'down';
      const failed = await call(resend, { params: { id: old.id }, body: {}, staff: STAFF });
      mode = 'ok';
      assert.strictEqual(failed.statusCode, 502, 'a failed send is reported, not hidden');
      assert.ok(failed.body.message);
      assert.ok((await prisma.invoice.findUnique({ where: { id: old.id } })).emailedAt, 'the earlier send stays recorded');
    });

    await test('E7 migration backfill: invoices without a status become not_sent; schema-sync runs the same SQL', async () => {
      const sql = fs.readFileSync(path.join(__dirname, '../prisma/migrations/20261212150000_invoice_email_status/migration.sql'), 'utf8');
      const updates = sql.split('\n').filter((l) => l.startsWith('UPDATE ')).map((l) => l.replace(/;\s*$/, ''));
      assert.strictEqual(updates.length, 2);
      const sync = fs.readFileSync(path.join(__dirname, 'deploy_schema_sync.js'), 'utf8');
      for (const s of updates) assert.ok(sync.includes(s), `schema sync runs: ${s.slice(0, 60)}`);
      const u = await newUser();
      const user = await prisma.user.findUnique({ where: { id: u } });
      const legacy = await prisma.invoice.create({ data: { invoiceNumber: `CLR-LEG-${RUN}`, userId: u, amountInr: 1, subtotalInr: 1, buyerName: 'x', buyerEmail: user.email, planKey: 'starter', planName: 'Starter', minutesCredited: 0 } });
      assert.strictEqual(legacy.emailStatus, null);
      for (const s of updates) await prisma.$executeRawUnsafe(s);
      assert.strictEqual((await prisma.invoice.findUnique({ where: { id: legacy.id } })).emailStatus, 'not_sent');
    });

    await test('E8 every self-serve fulfilment path emails the invoice; proforma payments keep their own email', async () => {
      const src = fs.readFileSync(path.join(__dirname, '../src/services/PlanFulfillmentService.ts'), 'utf8');
      assert.ok(/if \(!params\.issueInvoice && !result\.isIdempotent[^\n]*emailInvoiceInBackground/.test(src), 'fulfillPlanPurchase starts the email');
      const pf = fs.readFileSync(path.join(__dirname, '../src/admin/invoicing/proforma.ts'), 'utf8');
      assert.ok(/async function emailPaidInvoice[\s\S]{0,600}emailInvoice\(pf\.taxInvoice\.id\)/.test(pf), 'paid proforma uses the same email path');
      const rec = fs.readFileSync(path.join(__dirname, '../src/services/PaymentReconciliationService.ts'), 'utf8');
      assert.ok(rec.includes('emailPendingInvoices()'), 'the 15-minute job retries');
      assert.strictEqual(typeof pfm.resendTaxInvoiceEmail, 'function');
    });
  } finally {
    email.setInvoiceEmailTransportForTests(null);
    await prisma.adminAuditLog.deleteMany({ where: { staffId: { in: staffIds } } }).catch(() => undefined);
    await prisma.staffUser.deleteMany({ where: { id: { in: staffIds } } }).catch(() => undefined);
    await prisma.invoice.deleteMany({ where: { userId: { in: userIds } } }).catch(() => undefined);
    await prisma.paymentTransaction.deleteMany({ where: { userId: { in: userIds } } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch((e) => console.error('cleanup', e.message));
  }

  console.log(`\nInvoice email: ${passed}/${total} passed`);
  await prisma.$disconnect();
  process.exit(passed === total ? 0 : 1);
}

main().catch(async (err) => { console.error(err); await prisma.$disconnect().catch(() => undefined); process.exit(1); });
