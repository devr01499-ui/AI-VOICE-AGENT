require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Admin invoicing (2026-12-02, docs/INVOICING.md): proforma → Razorpay link → payment → GST tax
 * invoice. Production code against the local TEST database; only the Razorpay client and the email
 * transport are replaced (their own seams).
 *
 *  I1  GST maths in paise: CGST+SGST vs IGST, totals add up, amount in words, GSTIN check digit
 *  I2  Seller details: owner only, validated (GSTIN check digit, PAN = GSTIN, IFSC, PIN), reason, audited
 *  I3  Proforma: server price (body amounts ignored), discount cap, one plan, limits, place of supply,
 *      consecutive PI- numbers under concurrency, drafts editable, sent ones not
 *  I4  Send: one link for exactly the total, payment-link row for customers only, PDF + link emailed,
 *      a second send re-emails without a second link
 *  I5  Webhook: wrong amount → not paid; paid → tax invoice (CLR- series shared with website
 *      purchases), payment record, plan minutes credited once, link row paid, invoice emailed;
 *      replay idempotent; one payment cannot pay two documents
 *  I6  Lead without account: tax invoice now, minutes when linked to the account (once)
 *  I7  Offline payment: exact amount, past date, link cancelled first, reference unique
 *  I8  Cancel: link cancelled at Razorpay; a payment after cancel is flagged, never invoiced
 *  I9  Reconcile: missed webhook found via Razorpay, expired links, stuck "sending" released
 *  I10 Routes: PDFs (application/pdf, never cached), bad ids 404, plain 400s; roles
 *  I11 CRM approval creates and sends a proforma; a failed send is retried with the same proforma
 *  I12 Not GST-registered (owner 2026-12-02): no GST anywhere, drafts re-saved when it changes; GSTIN turns GST on
 *  I13 Webhook ready: answers before the email (Razorpay 5 s limit); expired/cancelled links; missed plan-link payments reconciled
 *  I14 Tester audit: reused UTR keeps the live link; no audit for refused attempts; cleared GSTIN beats COMPANY_GSTIN; plan switched off before payment
 *
 * Run: npm run test:invoicing   (part of npm run test:security)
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
function call(fn, { params = {}, query = {}, body = {}, staff } = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {} };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; resolve(res); return res; };
    res.send = (b) => { res.body = b; resolve(res); return res; };
    res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
    const req = { params, query, body, headers: {}, ip: '127.0.0.1', get: () => 'test-agent', staff };
    Promise.resolve(fn(req, res, (err) => resolve({ statusCode: 'next', body: String(err && err.stack || err) })))
      .catch((e) => resolve({ statusCode: 'threw', body: String(e && e.stack || e) }));
  });
}

async function main() {
  console.log('\n--- ADMIN INVOICING ---');
  const RUN = crypto.randomUUID().slice(0, 8);
  const gst = require('../dist/admin/invoicing/gst');
  const seller = require('../dist/admin/invoicing/seller');
  const pfm = require('../dist/admin/invoicing/proforma');
  const email = require('../dist/admin/invoicing/email');
  const { adminInvoicingRouter } = require('../dist/routes/adminInvoicing');
  const { handlePaymentLinkPaidForTests } = require('../dist/routes/razorpayWebhook');
  const { BillingService } = require('../dist/services/BillingService');
  const { fulfillPlanPurchase } = require('../dist/services/PlanFulfillmentService');
  const { hasPermission } = require('../dist/admin/permissions');
  const crm = require('../dist/admin/crm');

  const userIds = [];
  const staffIds = [];
  const savedSeller = await prisma.adminSetting.findUnique({ where: { key: 'invoice_seller' } });
  const savedEnvGstin = process.env.COMPANY_GSTIN;
  delete process.env.COMPANY_GSTIN;

  const staffRow = async (role) => {
    const row = await prisma.staffUser.create({ data: { email: `inv-${role}-${RUN}-${crypto.randomUUID().slice(0, 4)}@claritiy-test.co.in`, name: `${role} ${RUN}`, role, status: 'active', createdBy: 'test' } });
    staffIds.push(row.id);
    return { id: row.id, email: row.email, name: row.name, role, status: 'active' };
  };
  const OWNER = await staffRow('owner');
  const ADMIN = await staffRow('admin');
  const FINANCE = await staffRow('finance');
  const SALES = await staffRow('sales');
  const ctx = (staff) => ({ staff, ip: '127.0.0.1', userAgent: 'test', requestId: `req-${RUN}` });
  const newUser = async (extra = {}) => {
    const id = crypto.randomUUID();
    await prisma.user.create({ data: { id, email: `inv-${id.slice(0, 8)}@claritiy-test.co.in`, fullName: `Buyer ${id.slice(0, 4)}`, passwordHash: 'x', accountType: 'free', callingBalanceMinutes: 0, minutesRemainingSeconds: 0, ...extra } });
    userIds.push(id);
    return id;
  };
  const rejects = async (p, status, code) => {
    try { await p; } catch (err) {
      assert.strictEqual(err.status, status, `${err.code}: ${err.message}`);
      if (code) assert.strictEqual(err.code, code, err.message);
      return err;
    }
    throw new Error(`expected a ${status} refusal`);
  };

  // Razorpay client and email transport (their own test seams).
  const gw = { links: [], cancels: [], fetch: {}, payments: {}, failCreate: 0, failCancel: false };
  BillingService.setRazorpayClientForTests({
    orders: { create: async (o) => ({ id: `order_${crypto.randomUUID().slice(0, 8)}`, ...o }), fetch: async () => ({ notes: {} }) },
    payments: { fetch: async (id) => gw.payments[id] || {}, refund: async () => ({ id: 'rfnd_x' }) },
    paymentLink: {
      create: async (o) => {
        if (gw.failCreate > 0) { gw.failCreate--; throw new Error('gateway down'); }
        const id = `plink_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
        gw.links.push({ id, ...o });
        return { id, short_url: `https://rzp.io/i/${id.slice(6, 14)}`, status: 'created', ...o };
      },
      cancel: async (id) => { if (gw.failCancel) throw new Error('already paid'); gw.cancels.push(id); return { id, status: 'cancelled' }; },
      fetch: async (id) => gw.fetch[id] || { id, status: 'created', payments: [] },
    },
  });
  const mails = [];
  email.setInvoiceEmailTransportForTests(async (m) => { mails.push(m); });

  const SELLER = { legalName: 'Test Seller Private Limited', tradeName: 'Claritiy Voice', addressLine1: '1 Test Road', city: 'Bengaluru', pincode: '560001', gstin: '29AABCU9603R1ZJ', pan: 'AABCU9603R', email: 'billing@claritiy-test.co.in', defaultSac: '998413', reason: 'test setup' };
  const paidHook = (linkId, payId, amount, notes = {}) => handlePaymentLinkPaidForTests({
    payment_link: { entity: { id: linkId, notes } },
    payment: { entity: { id: payId, amount, currency: 'INR', status: 'captured', order_id: `order_${payId}`, created_at: Math.floor(Date.now() / 1000) } },
  });
  /** Polls until the condition holds (5 s), else fails. */
  const waitFor = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error('condition not met in time'); };
  const minutesOf = async (id) => (await prisma.user.findUnique({ where: { id }, select: { minutesRemainingSeconds: true } })).minutesRemainingSeconds;

  try {
    await test('I1 GST maths in paise, amount in words, GSTIN check digit', async () => {
      const line = (amountPaise) => ({ kind: 'custom', description: 'x', sac: '998413', quantity: 1, unitPaise: amountPaise, discountPercent: 0, amountPaise });
      const intra = gst.computeTotals([line(379900)], '29', '29');
      assert.deepStrictEqual([intra.taxablePaise, intra.cgstPaise, intra.sgstPaise, intra.igstPaise], [321949, 28975, 28976, 0]);
      assert.strictEqual(intra.taxablePaise + intra.cgstPaise + intra.sgstPaise, 379900, 'adds up to the total exactly');
      const inter = gst.computeTotals([line(379900)], '29', '27');
      assert.deepStrictEqual([inter.gstMode, inter.igstPaise, inter.cgstPaise], ['inter', 57951, 0]);
      assert.strictEqual(gst.computeTotals([line(100)], null, '29').gstMode, 'inter', 'no seller state: IGST');
      const parts = gst.lineTaxables([line(100001), line(200002), line(33)], gst.computeTotals([line(100001), line(200002), line(33)], '29', '29').taxablePaise);
      assert.strictEqual(parts.reduce((a, b) => a + b, 0), Math.round(300036 * 100 / 118), 'line taxables add up to the document');
      assert.strictEqual(gst.amountInWords(379950), 'Rupees Three Thousand Seven Hundred Ninety-Nine and Fifty Paise Only');
      assert.strictEqual(gst.amountInWords(1_23_45_67_800), 'Rupees One Crore Twenty-Three Lakh Forty-Five Thousand Six Hundred Seventy-Eight Only');
      assert.strictEqual(gst.isValidGstin('27AAPFU0939F1ZV'), true);
      assert.strictEqual(gst.isValidGstin('29AABCU9603R1ZJ'), true);
      assert.strictEqual(gst.isValidGstin('27AAPFU0939F1ZX'), false, 'wrong check digit');
      assert.strictEqual(gst.isValidGstin('99AAPFU0939F1ZV'), false, 'unknown state');
      const none = gst.computeTotals([line(379900)], '29', '29', false);
      assert.deepStrictEqual([none.gstMode, none.taxablePaise, none.cgstPaise + none.sgstPaise + none.igstPaise], ['none', 379900, 0], 'not registered: no GST');
    });

    await test('I2 seller details: owner only, validated, reason required, audited', async () => {
      assert.ok(hasPermission('owner', 'invoices:settings') && !hasPermission('admin', 'invoices:settings') && !hasPermission('finance', 'invoices:settings'));
      await rejects(seller.updateSellerProfile({ ...SELLER, gstin: '29AABCU9603R1ZM' }, ctx(OWNER)), 400, 'INVALID_GSTIN');
      await rejects(seller.updateSellerProfile({ ...SELLER, pan: 'AAAAA1111A' }, ctx(OWNER)), 400, 'PAN_MISMATCH');
      await rejects(seller.updateSellerProfile({ ...SELLER, bankIfsc: 'HDFC1234567' }, ctx(OWNER)), 400, 'INVALID_IFSC');
      await rejects(seller.updateSellerProfile({ ...SELLER, reason: '' }, ctx(OWNER)), 400, 'REASON_REQUIRED');
      const s = await seller.updateSellerProfile(SELLER, ctx(OWNER));
      assert.strictEqual(s.stateCode, '29', 'state from the GSTIN');
      assert.ok(seller.isTaxInvoiceReady(s));
      const audit = await prisma.adminAuditLog.findFirst({ where: { action: 'invoices:seller_update', staffId: OWNER.id } });
      assert.ok(audit, 'audited');
      const put = await call(handlerOf(adminInvoicingRouter, 'put', '/seller'), { body: { pincode: '12', reason: 'typo' }, staff: OWNER });
      assert.strictEqual(put.statusCode, 400);
    });

    let customer; let pf1;
    await test('I3 proforma: server price, discount cap, one plan, limits, place of supply, consecutive numbers', async () => {
      customer = await newUser();
      const base = { customerUserId: customer, buyer: { stateCode: '29', company: 'Sunrise Dental' } };
      // A body amount is ignored: the plan price comes from the server.
      const p = await pfm.createProforma({ ...base, lines: [{ kind: 'plan', planKey: 'growth', discountPercent: 10, unitInr: 1, amountPaise: 100 }, { kind: 'custom', description: 'Onboarding', quantity: 2, unitInr: 5900 }] }, ctx(ADMIN));
      const lines = p.lines;
      assert.strictEqual(lines[0].amountPaise, Math.round(10799 * 0.9) * 100, 'plan price from the server');
      assert.strictEqual(p.totalPaise, Math.round(10799 * 0.9) * 100 + 1180000);
      assert.strictEqual(p.gstMode, 'intra');
      assert.match(p.number, /^PI-FY\d\d-\d\d-\d{4}$/);
      assert.strictEqual(p.status, 'draft');
      pf1 = p;
      await rejects(pfm.createProforma({ ...base, lines: [{ kind: 'plan', planKey: 'growth', discountPercent: 10 }] }, ctx(FINANCE)), 403, 'OVER_DISCOUNT_CAP');
      await rejects(pfm.createProforma({ ...base, lines: [{ kind: 'plan', planKey: 'growth' }, { kind: 'plan', planKey: 'starter' }] }, ctx(ADMIN)), 400);
      await rejects(pfm.createProforma({ ...base, lines: [{ kind: 'plan', planKey: 'imaginary' }] }, ctx(ADMIN)), 400);
      await rejects(pfm.createProforma({ ...base, lines: [{ kind: 'custom', description: 'Huge', quantity: 1, unitInr: 20000000 }] }, ctx(ADMIN)), 400);
      await rejects(pfm.createProforma({ ...base, lines: [{ kind: 'custom', description: 'Odd', quantity: 1, unitInr: 10.555 }] }, ctx(ADMIN)), 400);
      await rejects(pfm.createProforma({ customerUserId: customer, buyer: {}, lines: [{ kind: 'custom', description: 'No state', unitInr: 100 }] }, ctx(ADMIN)), 400);
      await rejects(pfm.createProforma({ ...base, buyer: { ...base.buyer, gstin: '27AAPFU0939F1ZX' }, lines: [{ kind: 'custom', description: 'Bad GSTIN', unitInr: 100 }] }, ctx(ADMIN)), 400);
      const reg = await pfm.createProforma({ ...base, buyer: { stateCode: '29', gstin: '27AAPFU0939F1ZV' }, lines: [{ kind: 'custom', description: 'Registered buyer', unitInr: 118 }] }, ctx(ADMIN));
      assert.deepStrictEqual([reg.buyerStateCode, reg.gstMode, reg.taxablePaise, reg.igstPaise], ['27', 'inter', 10000, 1800], 'place of supply from the buyer GSTIN');
      // Concurrency: five at once take five consecutive numbers.
      const made = await Promise.all([1, 2, 3, 4, 5].map((n) => pfm.createProforma({ ...base, lines: [{ kind: 'custom', description: `Item ${n}`, unitInr: 100 }] }, ctx(ADMIN))));
      const nums = made.map((m) => Number(m.number.slice(-4))).sort((a, b) => a - b);
      assert.strictEqual(new Set(nums).size, 5, 'unique numbers');
      assert.strictEqual(nums[4] - nums[0], 4, 'consecutive');
      const edited = await pfm.updateDraftProforma(made[0].id, { ...base, lines: [{ kind: 'custom', description: 'Edited', unitInr: 250 }] }, ctx(ADMIN));
      assert.strictEqual(edited.totalPaise, 25000);
    });

    await test('I4 send: one link for exactly the total, link row for customers, PDF and link emailed; re-send keeps the link', async () => {
      const before = gw.links.length;
      const r = await pfm.sendProforma(pf1.id, { expiresInDays: 5 }, ctx(ADMIN));
      assert.strictEqual(r.proforma.status, 'sent');
      assert.strictEqual(gw.links.length, before + 1);
      const link = gw.links[gw.links.length - 1];
      assert.strictEqual(link.amount, pf1.totalPaise, 'gateway amount = document total');
      assert.deepStrictEqual([link.notes.purpose, link.notes.proformaId, link.notes.userId], ['proforma', pf1.id, customer]);
      const row = await prisma.paymentLink.findUnique({ where: { id: r.proforma.paymentLinkId } });
      assert.strictEqual(row.amountInr, pf1.totalPaise / 100);
      assert.strictEqual(r.emailed, true);
      const mail = mails[mails.length - 1];
      assert.strictEqual(mail.attachments[0].content.subarray(0, 4).toString(), '%PDF');
      assert.ok(mail.html.includes(r.proforma.payUrl), 'pay link in the email');
      await pfm.sendProforma(pf1.id, {}, ctx(ADMIN));
      assert.strictEqual(gw.links.length, before + 1, 'no second link');
      await rejects(pfm.updateDraftProforma(pf1.id, { customerUserId: customer, buyer: { stateCode: '29' }, lines: [{ kind: 'custom', description: 'x', unitInr: 1 }] }, ctx(ADMIN)), 409, 'NOT_DRAFT');
    });

    await test('I5 webhook: wrong amount refused; paid → tax invoice, payment record, minutes once, link paid, emailed; replay idempotent', async () => {
      const pf = await prisma.proformaInvoice.findUnique({ where: { id: pf1.id } });
      await paidHook(pf.razorpayLinkId, `pay_bad_${RUN}`, pf.totalPaise - 100);
      assert.strictEqual((await prisma.proformaInvoice.findUnique({ where: { id: pf1.id } })).status, 'sent', 'wrong amount: not paid');
      // A website purchase in between: one shared CLR- series.
      const web = await fulfillPlanPurchase({ userId: customer, orderId: `order_web_${RUN}`, paymentId: `pay_web_${RUN}`, planKey: 'starter', source: 'self_serve' });
      // The website purchase emails its own invoice (owner 2026-12-12) before the proforma payment.
      await waitFor(async () => mails.some((m) => m.attachments[0].filename === `${web.invoice.invoiceNumber}.pdf`));
      const minsBefore = await minutesOf(customer);
      const mailsBefore = mails.length;
      await paidHook(pf.razorpayLinkId, `pay_ok_${RUN}`, pf.totalPaise);
      const paid = await prisma.proformaInvoice.findUnique({ where: { id: pf1.id }, include: { taxInvoice: true } });
      assert.strictEqual(paid.status, 'paid');
      assert.strictEqual(paid.fulfilment, 'done');
      const inv = paid.taxInvoice;
      assert.ok(inv, 'tax invoice issued');
      assert.strictEqual(Number(inv.invoiceNumber.slice(-4)), Number(web.invoice.invoiceNumber.slice(-4)) + 1, 'next number after the website invoice');
      assert.strictEqual(inv.amountInr, pf.totalPaise / 100);
      assert.strictEqual(inv.sellerGstin, SELLER.gstin);
      assert.strictEqual(inv.lines.length, 2);
      const ptx = await prisma.paymentTransaction.findUnique({ where: { paymentId: `pay_ok_${RUN}` } });
      assert.ok(ptx && ptx.invoiceNo === inv.invoiceNumber && ptx.amount === pf.totalPaise / 100);
      const plan = paid.lines.find((l) => l.kind === 'plan');
      const mins = await minutesOf(customer);
      assert.strictEqual(mins - minsBefore, plan.minutes * 60, 'exactly the plan minutes credited');
      assert.strictEqual((await prisma.paymentLink.findUnique({ where: { id: paid.paymentLinkId } })).status, 'paid', 'link row paid (CRM → Won)');
      // The webhook answers first; the email follows a moment later (Razorpay's 5 s limit).
      await waitFor(async () => Boolean((await prisma.proformaInvoice.findUnique({ where: { id: pf1.id } })).taxInvoiceEmailedAt));
      assert.strictEqual(mails.length, mailsBefore + 1);
      assert.strictEqual(mails[mails.length - 1].attachments[0].filename, `${inv.invoiceNumber}.pdf`);
      assert.strictEqual((await prisma.invoice.findUnique({ where: { id: inv.id } })).emailStatus, 'sent', 'console shows the proforma invoice emailed');
      // Replay: nothing doubles.
      await paidHook(pf.razorpayLinkId, `pay_ok_${RUN}`, pf.totalPaise);
      assert.strictEqual(await prisma.invoice.count({ where: { proformaId: pf1.id } }), 1);
      assert.strictEqual(await minutesOf(customer), mins, 'minutes credited once');
      assert.strictEqual(mails.length, mailsBefore + 1, 'emailed once');
      // The same Razorpay payment cannot pay another document.
      const other = await pfm.createProforma({ customerUserId: customer, buyer: { stateCode: '29' }, lines: [{ kind: 'custom', description: 'Other', unitInr: pf.totalPaise / 100 }] }, ctx(ADMIN));
      const sentOther = await pfm.sendProforma(other.id, {}, ctx(ADMIN));
      assert.strictEqual(await pfm.markProformaPaid(other.id, { method: 'razorpay', reference: `pay_ok_${RUN}`, amountPaise: other.totalPaise, paidAt: new Date() }, 'webhook'), 'rejected');
      assert.strictEqual((await prisma.proformaInvoice.findUnique({ where: { id: sentOther.proforma.id } })).status, 'sent');
    });

    let leadPf;
    await test('I6 lead without account: tax invoice now, minutes once linked to the account', async () => {
      const p = await pfm.createProforma({ buyer: { name: 'Lead Person', company: 'Lead Co', email: `lead-${RUN}@claritiy-test.co.in`, stateCode: '27' }, lines: [{ kind: 'plan', planKey: 'starter' }] }, ctx(ADMIN));
      const s = await pfm.sendProforma(p.id, {}, ctx(ADMIN));
      assert.strictEqual(s.proforma.paymentLinkId, null, 'no account: no payment-link row');
      assert.strictEqual(gw.links[gw.links.length - 1].notes.userId, undefined);
      await paidHook(s.proforma.razorpayLinkId, `pay_lead_${RUN}`, p.totalPaise);
      leadPf = await prisma.proformaInvoice.findUnique({ where: { id: p.id }, include: { taxInvoice: true } });
      assert.deepStrictEqual([leadPf.status, leadPf.fulfilment, leadPf.taxInvoice.userId], ['paid', 'pending_account', null]);
      assert.strictEqual(leadPf.taxInvoice.paymentTransactionId, null);
      const acct = await newUser();
      await rejects(pfm.attachProformaToAccount(p.id, { customerUserId: acct, reason: 'x' }, ctx(ADMIN)), 400);
      await pfm.attachProformaToAccount(p.id, { customerUserId: acct, reason: 'Lead signed up' }, ctx(FINANCE));
      const after = await prisma.proformaInvoice.findUnique({ where: { id: p.id }, include: { taxInvoice: true } });
      assert.deepStrictEqual([after.userId, after.fulfilment, after.taxInvoice.userId], [acct, 'done', acct]);
      assert.ok(after.taxInvoice.paymentTransactionId, 'payment record linked');
      const starterMinutes = after.lines[0].minutes;
      assert.strictEqual(await minutesOf(acct), starterMinutes * 60, 'plan minutes credited');
      await rejects(pfm.attachProformaToAccount(p.id, { customerUserId: acct, reason: 'again' }, ctx(FINANCE)), 409, 'ALREADY_LINKED');
      assert.strictEqual(await minutesOf(acct), starterMinutes * 60, 'once');
    });

    await test('I7 offline payment: exact amount, date, online link cancelled first, reference used once', async () => {
      assert.ok(hasPermission('finance', 'invoices:record_payment') && !hasPermission('sales', 'invoices:record_payment'));
      const p = await pfm.createProforma({ customerUserId: customer, buyer: { stateCode: '29' }, lines: [{ kind: 'custom', description: 'Annual support', unitInr: 11800 }] }, ctx(ADMIN));
      const s = await pfm.sendProforma(p.id, {}, ctx(ADMIN));
      const ok = { method: 'bank_transfer', reference: `UTR${RUN}`, paidOn: new Date().toISOString().slice(0, 10), amountInr: 11800 };
      await rejects(pfm.recordOfflinePayment(p.id, { ...ok, amountInr: 11000 }, ctx(FINANCE)), 400);
      await rejects(pfm.recordOfflinePayment(p.id, { ...ok, paidOn: '2099-01-01' }, ctx(FINANCE)), 400);
      await rejects(pfm.recordOfflinePayment(p.id, { ...ok, method: 'crypto' }, ctx(FINANCE)), 400);
      const done = await pfm.recordOfflinePayment(p.id, ok, ctx(FINANCE));
      assert.strictEqual(done.status, 'paid');
      assert.ok(gw.cancels.includes(s.proforma.razorpayLinkId), 'online link cancelled first');
      assert.deepStrictEqual([done.taxInvoice && done.taxInvoice.invoiceNumber.startsWith('CLR-')], [true]);
      const inv = await prisma.invoice.findUnique({ where: { proformaId: p.id } });
      assert.deepStrictEqual([inv.paymentMethod, inv.paymentReference], ['bank_transfer', `UTR${RUN}`]);
      const p2 = await pfm.createProforma({ customerUserId: customer, buyer: { stateCode: '29' }, lines: [{ kind: 'custom', description: 'Second', unitInr: 11800 }] }, ctx(ADMIN));
      await rejects(pfm.recordOfflinePayment(p2.id, ok, ctx(FINANCE)), 409, 'REFERENCE_USED');
      assert.ok(await prisma.adminAuditLog.findFirst({ where: { action: 'invoices:offline_payment', targetId: p.id } }), 'audited');
    });

    await test('I8 cancel: link cancelled at Razorpay; a payment after cancel is flagged, never invoiced', async () => {
      const p = await pfm.createProforma({ customerUserId: customer, buyer: { stateCode: '29' }, lines: [{ kind: 'custom', description: 'Cancel me', unitInr: 500 }] }, ctx(ADMIN));
      const s = await pfm.sendProforma(p.id, {}, ctx(ADMIN));
      await rejects(pfm.cancelProforma(p.id, { reason: '' }, ctx(ADMIN)), 400);
      gw.failCancel = true;
      await rejects(pfm.cancelProforma(p.id, { reason: 'Customer changed mind' }, ctx(ADMIN)), 409, 'LINK_NOT_CANCELLED');
      gw.failCancel = false;
      const c = await pfm.cancelProforma(p.id, { reason: 'Customer changed mind' }, ctx(ADMIN));
      assert.strictEqual(c.status, 'cancelled');
      assert.ok(gw.cancels.includes(s.proforma.razorpayLinkId));
      await paidHook(s.proforma.razorpayLinkId, `pay_late_${RUN}`, p.totalPaise);
      assert.strictEqual(await prisma.invoice.count({ where: { proformaId: p.id } }), 0, 'never invoiced');
      await rejects(pfm.cancelProforma(pf1.id, { reason: 'too late' }, ctx(ADMIN)), 409, 'NOT_OPEN');
    });

    await test('I9 reconcile: a missed webhook is found at Razorpay; expired links; stuck sending released', async () => {
      const p = await pfm.createProforma({ customerUserId: customer, buyer: { stateCode: '29' }, lines: [{ kind: 'custom', description: 'Missed webhook', unitInr: 700 }] }, ctx(ADMIN));
      const s = await pfm.sendProforma(p.id, {}, ctx(ADMIN));
      gw.fetch[s.proforma.razorpayLinkId] = { status: 'paid', payments: [{ payment_id: `pay_rec_${RUN}` }] };
      gw.payments[`pay_rec_${RUN}`] = { id: `pay_rec_${RUN}`, amount: p.totalPaise, currency: 'INR', status: 'captured', created_at: Math.floor(Date.now() / 1000) };
      const e = await pfm.createProforma({ customerUserId: customer, buyer: { stateCode: '29' }, lines: [{ kind: 'custom', description: 'Will expire', unitInr: 700 }] }, ctx(ADMIN));
      const se = await pfm.sendProforma(e.id, {}, ctx(ADMIN));
      gw.fetch[se.proforma.razorpayLinkId] = { status: 'expired', payments: [] };
      const stuck = await pfm.createProforma({ customerUserId: customer, buyer: { stateCode: '29' }, lines: [{ kind: 'custom', description: 'Stuck', unitInr: 700 }] }, ctx(ADMIN));
      await prisma.$executeRawUnsafe(`UPDATE proforma_invoices SET status = 'sending', updated_at = NOW() - INTERVAL '20 minutes' WHERE id = '${stuck.id}'`);
      await pfm.reconcileProformas();
      const rp = await prisma.proformaInvoice.findUnique({ where: { id: p.id }, include: { taxInvoice: true } });
      assert.deepStrictEqual([rp.status, rp.paymentReference, Boolean(rp.taxInvoice)], ['paid', `pay_rec_${RUN}`, true]);
      assert.strictEqual((await prisma.proformaInvoice.findUnique({ where: { id: e.id } })).status, 'expired');
      assert.strictEqual((await prisma.proformaInvoice.findUnique({ where: { id: stuck.id } })).status, 'draft');
      // An expired one can be sent again with a fresh link.
      const again = await pfm.sendProforma(e.id, {}, ctx(ADMIN));
      assert.ok(again.proforma.razorpayLinkId !== se.proforma.razorpayLinkId && again.proforma.status === 'sent');
    });

    await test('I10 routes: PDFs not cached, website invoices too; bad ids 404; plain 400s; roles', async () => {
      const pdf = await call(handlerOf(adminInvoicingRouter, 'get', '/proformas/:id/pdf'), { params: { id: pf1.id }, query: { download: '1' }, staff: SALES });
      assert.strictEqual(pdf.statusCode, 200, String(pdf.body));
      assert.strictEqual(pdf.headers['content-type'], 'application/pdf');
      assert.strictEqual(pdf.headers['cache-control'], 'private, no-store');
      assert.match(pdf.headers['content-disposition'], /^attachment; filename="PI-FY/);
      assert.strictEqual(pdf.body.subarray(0, 4).toString(), '%PDF');
      const web = await prisma.invoice.findFirst({ where: { userId: customer, proformaId: null } });
      const wpdf = await call(handlerOf(adminInvoicingRouter, 'get', '/tax-invoices/:id/pdf'), { params: { id: web.id }, staff: SALES });
      assert.strictEqual(wpdf.statusCode, 200);
      assert.strictEqual(wpdf.body.subarray(0, 4).toString(), '%PDF');
      assert.strictEqual((await call(handlerOf(adminInvoicingRouter, 'get', '/proformas/:id'), { params: { id: 'nope' }, staff: SALES })).statusCode, 404);
      assert.strictEqual((await call(handlerOf(adminInvoicingRouter, 'get', '/proformas/:id'), { params: { id: crypto.randomUUID() }, staff: SALES })).statusCode, 404);
      const bad = await call(handlerOf(adminInvoicingRouter, 'post', '/proformas'), { body: { lines: [] }, staff: ADMIN });
      assert.deepStrictEqual([bad.statusCode, bad.body.error], [400, 'INVALID_INPUT']);
      const list = await call(handlerOf(adminInvoicingRouter, 'get', '/proformas'), { query: { status: 'paid', q: 'Sunrise' }, staff: SALES });
      assert.strictEqual(list.statusCode, 200);
      assert.ok(list.body.data.rows.every((r) => r.status === 'paid'));
      const taxList = await call(handlerOf(adminInvoicingRouter, 'get', '/tax-invoices'), { query: {}, staff: SALES });
      assert.ok(taxList.body.data.rows.length >= 1);
      assert.ok(hasPermission('sales', 'invoices:view') && !hasPermission('sales', 'invoices:create'), 'sales view only (CRM four-eyes)');
      assert.ok(!hasPermission('support', 'invoices:view'));
    });

    await test('I11 CRM approval creates and emails a proforma; a failed send is retried with the same proforma', async () => {
      const u = await newUser({ createdAt: new Date(Date.now() - 86400000) });
      await crm.syncBoard({ force: true });
      const d = await prisma.crmDeal.findUnique({ where: { userId: u } });
      const r = await crm.requestInvoice(d.id, { planKey: 'starter', idempotencyKey: `k-${crypto.randomUUID()}` }, ctx(SALES));
      gw.failCreate = 1;
      await rejects(crm.decideInvoiceRequest(r.id, { decision: 'approve' }, ctx(ADMIN)), 502);
      assert.strictEqual((await prisma.crmInvoiceRequest.findUnique({ where: { id: r.id } })).status, 'pending', 'released for a retry');
      assert.strictEqual(await prisma.proformaInvoice.count({ where: { crmInvoiceRequestId: r.id } }), 1, 'draft kept');
      const approved = await crm.decideInvoiceRequest(r.id, { decision: 'approve' }, ctx(ADMIN));
      assert.strictEqual(approved.status, 'approved');
      assert.strictEqual(await prisma.proformaInvoice.count({ where: { crmInvoiceRequestId: r.id } }), 1, 'same proforma');
      const pf = await prisma.proformaInvoice.findUnique({ where: { crmInvoiceRequestId: r.id } });
      assert.strictEqual(pf.status, 'sent');
      assert.strictEqual(approved.paymentLinkId, pf.paymentLinkId, 'CRM still points at the payment-link row');
      assert.strictEqual(pf.buyerStateCode, '29', 'place of supply: supplier state when no address is on record');
      await rejects(pfm.updateDraftProforma(pf.id, {}, ctx(ADMIN)), 409);
      // paid → Won as before
      await paidHook(pf.razorpayLinkId, `pay_crm_${RUN}`, pf.totalPaise);
      await prisma.crmDeal.update({ where: { id: d.id }, data: { stage: 'invoice' } });
      await crm.syncBoard({ force: true });
      assert.strictEqual((await prisma.crmDeal.findUnique({ where: { id: d.id } })).stage, 'won');
    });
    await test('I12 not GST-registered: no GST on proformas, invoices or website purchases; adding the GSTIN switches GST back on', async () => {
      const { PDFParse } = require('pdf-parse');
      const pdfText = async (buf) => (await new PDFParse({ data: buf }).getText()).text;
      // A draft made while registered, then the GSTIN is removed (not registered yet).
      const gstDraft = await pfm.createProforma({ customerUserId: customer, buyer: { stateCode: '29' }, lines: [{ kind: 'custom', description: 'Made while registered', unitInr: 1180 }] }, ctx(ADMIN));
      assert.strictEqual(gstDraft.gstMode, 'intra');
      await seller.updateSellerProfile({ gstin: '', pan: '', reason: 'Not GST-registered yet' }, ctx(OWNER));
      assert.strictEqual((await seller.getSellerProfile()).gstin, null);
      await rejects(pfm.sendProforma(gstDraft.id, {}, ctx(ADMIN)), 409, 'GST_STATUS_CHANGED');
      const fixed = await pfm.updateDraftProforma(gstDraft.id, { customerUserId: customer, buyer: { stateCode: '29' }, lines: [{ kind: 'custom', description: 'Made while registered', unitInr: 1180 }] }, ctx(ADMIN));
      assert.deepStrictEqual([fixed.gstMode, fixed.gstRate, fixed.taxablePaise, fixed.cgstPaise + fixed.sgstPaise + fixed.igstPaise], ['none', 0, 118000, 0], 're-saved: no GST');

      // A new one: no state needed, no tax at all, the total is the price.
      const p = await pfm.createProforma({ customerUserId: customer, buyer: {}, lines: [{ kind: 'plan', planKey: 'starter' }, { kind: 'custom', description: 'Setup', unitInr: 2000 }] }, ctx(ADMIN));
      assert.deepStrictEqual([p.gstMode, p.gstRate, p.buyerStateCode], ['none', 0, '']);
      assert.strictEqual(p.taxablePaise, p.totalPaise);
      assert.strictEqual(p.cgstPaise + p.sgstPaise + p.igstPaise, 0);
      const pText = await pdfText(await pfm.proformaPdf(p));
      assert.ok(/not registered under GST/i.test(pText), 'proforma says not registered');
      assert.ok(!/CGST|SGST|IGST|incl\. GST|Taxable value|Place of supply/.test(pText), 'no GST lines on the proforma');
      const mailsBefore = mails.length;
      const s = await pfm.sendProforma(p.id, {}, ctx(ADMIN));
      assert.ok(!mails[mails.length - 1].text.includes('GST included'), 'email does not claim GST');
      await paidHook(s.proforma.razorpayLinkId, `pay_nogst_${RUN}`, p.totalPaise);
      const inv = await prisma.invoice.findUnique({ where: { proformaId: p.id } });
      assert.deepStrictEqual([inv.sellerGstin, inv.gstRate, inv.gstAmountInr, inv.subtotalInr], [null, 0, 0, p.totalPaise / 100]);
      const iText = await pdfText((await pfm.taxInvoicePdf(inv.id)).pdf);
      assert.ok(/\bINVOICE\b/.test(iText) && !/TAX INVOICE|PAYMENT RECEIPT/.test(iText), 'titled Invoice');
      assert.ok(/not registered under GST/i.test(iText) && !/CGST|SGST|IGST|incl\. GST/.test(iText), 'no GST on the invoice');
      await waitFor(async () => mails.length >= mailsBefore + 2);
      assert.strictEqual(mails.length, mailsBefore + 2, 'proforma email + invoice email');
      assert.match(mails[mails.length - 1].subject, /^Invoice CLR-/);

      // Website purchase while not registered: no GST split stored, none shown.
      const web = await fulfillPlanPurchase({ userId: customer, orderId: `order_web2_${RUN}`, paymentId: `pay_web2_${RUN}`, planKey: 'starter', source: 'self_serve' });
      assert.deepStrictEqual([web.invoice.sellerGstin, web.invoice.gstRate, web.invoice.gstAmountInr, web.invoice.subtotalInr], [null, 0, 0, web.invoice.amountInr]);
      const { InvoiceService } = require('../dist/services/InvoiceService');
      const html = InvoiceService.generateInvoiceHtml(web.invoice);
      assert.ok(html.includes('Not registered under GST') && !/CGST|SGST|IGST|GST \(18%\)/.test(html));

      // Registered again: GST is added to new documents automatically.
      await seller.updateSellerProfile({ gstin: SELLER.gstin, pan: SELLER.pan, reason: 'GST registration received' }, ctx(OWNER));
      const after = await pfm.createProforma({ customerUserId: customer, buyer: { stateCode: '29' }, lines: [{ kind: 'custom', description: 'After registering', unitInr: 1180 }] }, ctx(ADMIN));
      assert.deepStrictEqual([after.gstMode, after.gstRate, after.taxablePaise, after.cgstPaise + after.sgstPaise], ['intra', 18, 100000, 18000]);
      const opts = await pfm.formOptions(null);
      assert.strictEqual(opts.seller.gstRegistered, true);
    });
    await test('I13 webhook ready: answers before the email (5 s limit); expired/cancelled links close at once; a missed plan-link payment is found', async () => {
      const { handlePaymentLinkClosedForTests } = require('../dist/routes/razorpayWebhook');
      const { createPlanPaymentLink, reconcilePlanLinks } = require('../dist/admin/planLinks');
      // A slow email provider must not hold the webhook answer.
      email.setInvoiceEmailTransportForTests(async (m) => { await new Promise((r) => setTimeout(r, 2500)); mails.push(m); });
      const p = await pfm.createProforma({ customerUserId: customer, buyer: { stateCode: '29' }, lines: [{ kind: 'custom', description: 'Webhook speed', unitInr: 900 }] }, ctx(ADMIN));
      email.setInvoiceEmailTransportForTests(async (m) => { mails.push(m); });
      const s = await pfm.sendProforma(p.id, {}, ctx(ADMIN));
      email.setInvoiceEmailTransportForTests(async (m) => { await new Promise((r) => setTimeout(r, 2500)); mails.push(m); });
      const t0 = Date.now();
      await paidHook(s.proforma.razorpayLinkId, `pay_fast_${RUN}`, p.totalPaise);
      const tookMs = Date.now() - t0;
      const right = await prisma.proformaInvoice.findUnique({ where: { id: p.id }, include: { taxInvoice: true } });
      assert.ok(right.status === 'paid' && right.taxInvoice, 'paid and invoiced before answering');
      assert.ok(tookMs < 2500, `answered in ${tookMs} ms, without waiting for the 2.5 s email`);
      assert.strictEqual(right.taxInvoiceEmailedAt, null, 'email still on its way');
      await new Promise((r) => setTimeout(r, 3500));
      assert.ok((await prisma.proformaInvoice.findUnique({ where: { id: p.id } })).taxInvoiceEmailedAt, 'email sent afterwards');
      email.setInvoiceEmailTransportForTests(async (m) => { mails.push(m); });

      // payment_link.expired for a proforma; payment_link.cancelled for a Plans & Links link.
      const e = await pfm.createProforma({ customerUserId: customer, buyer: { stateCode: '29' }, lines: [{ kind: 'custom', description: 'Expires', unitInr: 300 }] }, ctx(ADMIN));
      const se = await pfm.sendProforma(e.id, {}, ctx(ADMIN));
      await handlePaymentLinkClosedForTests('payment_link.expired', { payment_link: { entity: { id: se.proforma.razorpayLinkId, status: 'expired' } } });
      assert.strictEqual((await prisma.proformaInvoice.findUnique({ where: { id: e.id } })).status, 'expired');
      assert.strictEqual((await prisma.paymentLink.findUnique({ where: { id: se.proforma.paymentLinkId } })).status, 'expired');
      const pl = await createPlanPaymentLink({ ...ctx(ADMIN), customerUserId: customer, planKey: 'starter', discountPercent: 0, expiresInDays: 7, reason: 'test link' });
      await handlePaymentLinkClosedForTests('payment_link.cancelled', { payment_link: { entity: { id: pl.link.razorpayLinkId } } });
      assert.strictEqual((await prisma.paymentLink.findUnique({ where: { id: pl.link.id } })).status, 'cancelled');

      // A Plans & Links link paid while no webhook arrived: the reconcile finds and fulfils it, once.
      const missed = await createPlanPaymentLink({ ...ctx(ADMIN), customerUserId: customer, planKey: 'starter', discountPercent: 0, expiresInDays: 7, reason: 'missed webhook' });
      gw.fetch[missed.link.razorpayLinkId] = { status: 'paid', payments: [{ payment_id: `pay_pl_${RUN}` }] };
      gw.payments[`pay_pl_${RUN}`] = { id: `pay_pl_${RUN}`, amount: Math.round(missed.link.amountInr * 100), currency: 'INR', status: 'captured' };
      const before = await minutesOf(customer);
      const r1 = await reconcilePlanLinks();
      assert.ok(r1.fulfilled >= 1, JSON.stringify(r1));
      assert.strictEqual((await prisma.paymentLink.findUnique({ where: { id: missed.link.id } })).status, 'paid');
      assert.strictEqual(await minutesOf(customer) - before, missed.link.minutes * 60, 'plan minutes credited');
      await reconcilePlanLinks();
      assert.strictEqual(await minutesOf(customer) - before, missed.link.minutes * 60, 'once');
      // A wrong amount at Razorpay is never fulfilled.
      const wrong = await createPlanPaymentLink({ ...ctx(ADMIN), customerUserId: customer, planKey: 'starter', discountPercent: 0, expiresInDays: 7, reason: 'wrong amount' });
      gw.fetch[wrong.link.razorpayLinkId] = { status: 'paid', payments: [{ payment_id: `pay_plw_${RUN}` }] };
      gw.payments[`pay_plw_${RUN}`] = { id: `pay_plw_${RUN}`, amount: 100, currency: 'INR', status: 'captured' };
      await reconcilePlanLinks();
      assert.strictEqual((await prisma.paymentLink.findUnique({ where: { id: wrong.link.id } })).status, 'created');
    });
    await test('I14 tester audit 2026-12-02: reused UTR never kills the live link; refused attempts are not audited; cleared GSTIN beats COMPANY_GSTIN; a plan switched off before payment still gets its invoice', async () => {
      // 1+2: a reference already used elsewhere is refused before the customer's online link is touched.
      const p = await pfm.createProforma({ customerUserId: customer, buyer: { stateCode: '29' }, lines: [{ kind: 'custom', description: 'Live link stays', unitInr: 500 }] }, ctx(ADMIN));
      const s = await pfm.sendProforma(p.id, {}, ctx(ADMIN));
      const auditsBefore = await prisma.adminAuditLog.count({ where: { action: 'invoices:offline_payment', targetId: p.id } });
      await rejects(pfm.recordOfflinePayment(p.id, { method: 'bank_transfer', reference: `UTR${RUN}`, paidOn: new Date().toISOString().slice(0, 10), amountInr: 500 }, ctx(FINANCE)), 409, 'REFERENCE_USED');
      assert.ok(!gw.cancels.includes(s.proforma.razorpayLinkId), 'the online link was not cancelled');
      assert.strictEqual((await prisma.proformaInvoice.findUnique({ where: { id: p.id } })).status, 'sent', 'still payable online');
      assert.strictEqual(await prisma.adminAuditLog.count({ where: { action: 'invoices:offline_payment', targetId: p.id } }), auditsBefore, 'a refused attempt is not logged as a payment');

      // 4: "not registered" saved on purpose wins over a COMPANY_GSTIN left on the server.
      process.env.COMPANY_GSTIN = '27AAPFU0939F1ZV';
      try {
        await seller.updateSellerProfile({ gstin: '', pan: '', reason: 'Not registered' }, ctx(OWNER));
        assert.strictEqual((await seller.getSellerProfile()).gstin, null, 'cleared GSTIN is not replaced by COMPANY_GSTIN');
      } finally {
        delete process.env.COMPANY_GSTIN;
        await seller.updateSellerProfile({ gstin: SELLER.gstin, pan: SELLER.pan, reason: 'Back to the test seller' }, ctx(OWNER));
      }

      // 5: a custom plan switched off between sending and payment: invoice issued, minutes flagged for a person.
      const key = `inv_custom_${RUN}`;
      await prisma.planCatalog.create({ data: { key, name: 'Custom Clinic', priceInr: 2500, minutes: 700, accountType: 'starter', customerUserId: customer, isPublic: false, active: true, createdBy: 'test' } });
      try {
        const cp = await pfm.createProforma({ customerUserId: customer, buyer: { stateCode: '29' }, lines: [{ kind: 'plan', planKey: key }] }, ctx(ADMIN));
        const cs = await pfm.sendProforma(cp.id, {}, ctx(ADMIN));
        await prisma.planCatalog.update({ where: { key }, data: { active: false } });
        const before = await minutesOf(customer);
        await paidHook(cs.proforma.razorpayLinkId, `pay_gone_${RUN}`, cp.totalPaise);
        const done = await prisma.proformaInvoice.findUnique({ where: { id: cp.id }, include: { taxInvoice: true } });
        assert.deepStrictEqual([done.status, done.fulfilment, Boolean(done.taxInvoice)], ['paid', 'needs_review', true], 'invoice issued, flagged for review');
        assert.strictEqual(await minutesOf(customer), before, 'no minutes from a switched-off plan');
        assert.ok(await prisma.paymentTransaction.findUnique({ where: { paymentId: `pay_gone_${RUN}` } }), 'payment recorded');
        await pfm.reconcileProformas();
        assert.strictEqual(await prisma.invoice.count({ where: { proformaId: cp.id } }), 1, 'no loop, one invoice');
      } finally {
        await prisma.planCatalog.deleteMany({ where: { key } });
      }
    });
  } finally {
    BillingService.setRazorpayClientForTests(null);
    email.setInvoiceEmailTransportForTests(null);
    if (savedEnvGstin !== undefined) process.env.COMPANY_GSTIN = savedEnvGstin;
    const ignore = () => undefined;
    const pfIds = (await prisma.proformaInvoice.findMany({ where: { createdByStaffId: { in: staffIds } }, select: { id: true } })).map((p) => p.id);
    await prisma.invoice.deleteMany({ where: { OR: [{ proformaId: { in: pfIds } }, { userId: { in: userIds } }] } }).catch(ignore);
    await prisma.proformaInvoice.deleteMany({ where: { id: { in: pfIds } } }).catch(ignore);
    await prisma.crmInvoiceRequest.deleteMany({ where: { deal: { userId: { in: userIds } } } }).catch(ignore);
    await prisma.crmActivity.deleteMany({ where: { deal: { userId: { in: userIds } } } }).catch(ignore);
    await prisma.crmDeal.deleteMany({ where: { userId: { in: userIds } } }).catch(ignore);
    await prisma.paymentLink.deleteMany({ where: { userId: { in: userIds } } }).catch(ignore);
    await prisma.minutesLedger.deleteMany({ where: { userId: { in: userIds } } }).catch(ignore);
    await prisma.paymentTransaction.deleteMany({ where: { userId: { in: userIds } } }).catch(ignore);
    await prisma.adminAuditLog.deleteMany({ where: { staffId: { in: staffIds } } }).catch(ignore);
    await prisma.auditLog.deleteMany({ where: { workspaceOwnerId: { in: userIds } } }).catch(ignore);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(ignore);
    await prisma.staffUser.deleteMany({ where: { id: { in: staffIds } } }).catch(ignore);
    if (savedSeller) await prisma.adminSetting.update({ where: { key: 'invoice_seller' }, data: { value: savedSeller.value } }).catch(ignore);
    else await prisma.adminSetting.deleteMany({ where: { key: 'invoice_seller' } }).catch(ignore);
    await prisma.$disconnect().catch(ignore);
  }
  console.log(`ADMIN INVOICING: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed`);
  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
