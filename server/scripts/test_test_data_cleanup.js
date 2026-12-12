require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Test data cleanup (owner request 2026-12-12, docs/TEST_DATA_CLEANUP.md). Production code against
 * the local TEST database; only the carrier release, the login delete and the KYC file delete are
 * replaced (their own test seams), plus the Razorpay client for the reconcile check.
 *
 *  T1  List: "likely test" finds test-looking accounts only; protected accounts are flagged, never offered
 *  T2  Delete a fully used test account: number released, login removed, every row gone (also tables
 *      without a database link), payments remembered as deleted, carrier sub-accounts listed, audited;
 *      a real account sharing a team with it is untouched
 *  T3  Refusals: no DELETE, no reason, too many, bad id, platform owner, staff login
 *  T4  A number in cool-off keeps the whole account (nothing deleted, login kept)
 *  T5  Login removal fails: account data kept, reported
 *  T6  A deleted payment never comes back: plan fulfilment, number redeem, review case, reconcile
 *  T7  Delete trial payments of a real account: payment, invoice, proforma, review case gone; account,
 *      plan and minutes kept; revenue total drops; next invoice number never reuses one
 *  T8  Routes: owner only; answers in the json.data envelope
 *  T9  Delete one customer (Customers page): preview, typed email, reason, payments tick, protected,
 *      cool-off; then everything gone, payments remembered, audited as customers:delete
 *  T10 Customer delete routes: owner and admin only; json.data envelope; errors mapped
 *  T11 Pasted emails: exact matches + not found; an admin-type test account with no number can be
 *      deleted, one holding a number cannot; the owner email stays protected
 *
 * Run: npm run test:test-data-cleanup   (part of npm run test:security)
 */
process.env.RAZORPAY_KEY_ID = 'rzp_test_fake_key_for_tests';
process.env.RAZORPAY_KEY_SECRET = 'test_only_checkout_secret';

const assert = require('assert');
const crypto = require('crypto');
const { prisma } = require('../dist/lib/prisma');
const cleanup = require('../dist/admin/testCleanup');
const { adminCleanupRouter, adminCustomerDeleteRouter } = require('../dist/routes/adminCleanup');
const { hasPermission } = require('../dist/admin/permissions');
const { ADMIN_EMAIL } = require('../dist/config/constants');
const { fulfillPlanPurchase } = require('../dist/services/PlanFulfillmentService');
const { BillingService } = require('../dist/services/BillingService');
const { reportPaymentIssue } = require('../dist/services/PaymentIssueService');
const { runPaymentReconciliation } = require('../dist/services/PaymentReconciliationService');
const { paymentSummary } = require('../dist/admin/paymentAnalytics');
const { nextTaxInvoiceNumber } = require('../dist/services/InvoiceService');
const email = require('../dist/admin/invoicing/email');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}
function handlerOf(router, method, p) {
  const layer = router.stack.find((l) => l.route && l.route.path === p && l.route.methods[method]);
  if (!layer) throw new Error(`route ${method.toUpperCase()} ${p} not found`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}
function call(fn, { params = {}, query = {}, body = {}, staff } = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200 };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; resolve(res); return res; };
    Promise.resolve(fn({ params, query, body, headers: {}, ip: '127.0.0.1', get: () => 'test-agent', staff }, res, (e) => resolve({ statusCode: 'next', body: String(e) })))
      .catch((e) => resolve({ statusCode: 'threw', body: String(e && e.stack || e) }));
  });
}

// Carrier, login and file seams.
const released = [];
const loginsDeleted = [];
let coolOff = new Set();
let loginFails = new Set();
cleanup.setCleanupSeamsForTests({
  release: async (n) => { if (coolOff.has(n.phoneNumber)) return { result: 'cool_off', retryAfter: new Date('2026-12-27T00:00:00Z') }; released.push(n.phoneNumber); return { result: 'released' }; },
  deleteLogin: async (id) => (loginFails.has(id) ? { ok: false, detail: 'The login could not be removed: auth down' } : (loginsDeleted.push(id), { ok: true })),
  deleteFiles: async () => ({ removed: 2 }),
});
email.setInvoiceEmailTransportForTests(async () => {});

// Razorpay (reconcile check).
const gwPayments = [];
BillingService.setRazorpayClientForTests({
  orders: { create: async (o) => ({ id: `order_${crypto.randomBytes(6).toString('hex')}`, ...o }), fetch: async () => ({ notes: { purpose: 'plan', planKey: 'starter' } }) },
  payments: { fetch: async () => ({}), all: async () => ({ items: gwPayments }) },
});

async function main() {
  console.log('\n--- TEST DATA CLEANUP ---');
  const RUN = crypto.randomUUID().slice(0, 8);
  const userIds = [];
  const staffIds = [];
  const newUser = async (emailAddr, extra = {}) => {
    const id = crypto.randomUUID();
    await prisma.user.create({ data: { id, email: emailAddr, fullName: extra.fullName || 'Person', passwordHash: 'x', accountType: extra.accountType || 'free', callingBalanceMinutes: 0, minutesRemainingSeconds: extra.seconds || 0 } });
    userIds.push(id);
    return id;
  };
  const ownerStaff = await prisma.staffUser.create({ data: { email: `owner-${RUN}@claritiy-staff.in`, name: 'Owner', role: 'owner', status: 'active', createdBy: 'test' } });
  staffIds.push(ownerStaff.id);
  const OWNER = { id: ownerStaff.id, email: ownerStaff.email, name: 'Owner', role: 'owner', status: 'active' };
  const ctx = { staff: OWNER, ip: '127.0.0.1', userAgent: 'test', requestId: `req-${RUN}` };
  const ok = { confirm: 'DELETE', reason: 'remove test accounts before launch' };

  const testA = await newUser(`e2e-${RUN}@example.org`, { fullName: 'Test Buyer' });
  const realB = await newUser(`asha.rao.${RUN}@gmail.com`, { fullName: 'Asha Rao', seconds: 6000 });
  // The platform owner is the owner email (test DB: reuse it if another suite made it).
  const platform = (await prisma.user.findFirst({ where: { email: { equals: ADMIN_EMAIL, mode: 'insensitive' } }, select: { id: true } }))?.id
    || await newUser(ADMIN_EMAIL, { accountType: 'admin', fullName: 'Owner' });
  const staffLogin = await newUser(ownerStaff.email, { fullName: 'Owner staff login' });

  try {
    await test('T1 list: "likely test" finds test-looking accounts only; protected accounts are flagged', async () => {
      const likely = await cleanup.listCleanupAccounts({ filter: 'likely', q: RUN });
      const ids = likely.rows.map((r) => r.id);
      assert.ok(ids.includes(testA), 'test account offered');
      assert.ok(!ids.includes(realB), 'real account not in the likely list');
      assert.ok(!ids.includes(platform) && !ids.includes(staffLogin), 'protected accounts never offered');
      const all = await cleanup.listCleanupAccounts({ filter: 'all', q: RUN });
      const byId = new Map(all.rows.map((r) => [r.id, r]));
      assert.ok(byId.get(realB) && !byId.get(realB).likelyTest && !byId.get(realB).protected);
      const owner = (await cleanup.listCleanupAccounts({ filter: 'all', q: ADMIN_EMAIL })).rows.find((r) => r.id === platform);
      assert.ok(owner && /platform owner/.test(owner.protected), 'owner email protected');
      assert.ok(/staff login/.test(byId.get(staffLogin).protected));
      assert.deepStrictEqual(cleanup.testSignals({ email: 'priya@acme.in', fullName: 'Priya' }), []);
      assert.ok(cleanup.testSignals({ email: 'rohit+test@gmail.com' }).length > 0);
      assert.ok(cleanup.testSignals({ email: 'x@mailinator.com' }).length > 0);
    });

    await test('T2 delete a fully used test account: every row gone, payments remembered, sub-accounts listed, audited', async () => {
      const u = testA;
      const agent = await prisma.agent.create({ data: { userId: u, name: 'Agent' } });
      const callRow = await prisma.call.create({ data: { userId: u, agentId: agent.id, recipientPhoneNumber: '+919800000001' } });
      await prisma.phoneNumber.create({ data: { phoneNumber: `+9180${RUN.replace(/\D/g, '').padEnd(8, '1').slice(0, 8)}`, userId: u, countryCode: 'IN', telephonyProvider: 'vobiz' } });
      await prisma.vobizSubAccount.create({ data: { userId: u, authId: `SA_V_${RUN}`, authToken: 'enc' } });
      await prisma.plivoSubAccount.create({ data: { userId: u, authId: `SA_P_${RUN}`, authToken: 'enc', name: 'p' } });
      await prisma.teamMember.create({ data: { ownerId: realB, memberId: u } });
      const fp = await fulfillPlanPurchase({ userId: u, orderId: `order_t2_${RUN}`, paymentId: `pay_t2_${RUN}`, planKey: 'starter', source: 'self_serve' });
      await prisma.proformaInvoice.create({ data: { number: `PI-T2-${RUN}`, userId: u, buyerName: 'x', buyerEmail: 'x@example.org', buyerStateCode: '29', sellerSnapshot: {}, lines: [], gstMode: 'none', listPaise: 100, totalPaise: 100, taxablePaise: 100, createdByStaffId: OWNER.id, createdByEmail: OWNER.email } });
      await prisma.paymentLink.create({ data: { userId: u, amountInr: 1, minutes: 1, razorpayLinkId: `plink_t2_${RUN}`, createdByStaffId: OWNER.id } });
      await prisma.planCatalog.create({ data: { key: `custom_t2_${RUN}`, name: 'Custom', priceInr: 1, minutes: 1, accountType: 'developer', customerUserId: u } });
      await prisma.customerAdminProfile.create({ data: { userId: u, tags: ['test'] } });
      await prisma.customerNote.create({ data: { userId: u, staffId: OWNER.id, body: 'note' } });
      await prisma.followUp.create({ data: { userId: u, staffId: OWNER.id, dueAt: new Date(), note: 'call' } });
      const alert = await prisma.systemAlert.create({ data: { userId: u, type: 'INFO', title: 't', message: 'm' } });
      await prisma.notificationReceipt.create({ data: { alertId: alert.id, userId: u } });
      await prisma.kycEmailLog.create({ data: { userId: u, eventType: 'approved' } });
      await prisma.supportSession.create({ data: { linkCodeHash: `h_${RUN}`, customerId: u, staffId: OWNER.id, staffEmail: OWNER.email, reason: 'r', linkExpiresAt: new Date() } });
      await prisma.phoneNumberOrder.create({ data: { internalOrganizationId: u, userId: u, selectedNumber: '+919800000002', priceSnapshot: 1, idempotencyKey: `idem_${RUN}` } });
      await prisma.geminiUsageEvent.create({ data: { userId: u, source: 'call', model: 'm' } });
      await reportPaymentIssue({ userId: u, paymentId: `pay_t2_${RUN}`, orderId: `order_t2_${RUN}`, amountInr: 1, reason: 'test case', source: 'reconciliation' });

      const res = await cleanup.deleteTestAccounts({ userIds: [u], ...ok }, ctx);
      const r = res.results[0];
      assert.strictEqual(r.outcome, 'deleted', JSON.stringify(r));
      assert.strictEqual(r.numbersReleased.length, 1, 'number returned to the carrier');
      assert.ok(released.length === 1 && loginsDeleted.includes(u), 'number released and login removed');
      assert.deepStrictEqual(res.carrierSubAccounts.map((s) => s.id).sort(), [`SA_P_${RUN}`, `SA_V_${RUN}`], 'carrier sub-accounts listed for manual deletion');

      assert.strictEqual(await prisma.user.count({ where: { id: u } }), 0);
      const left = {
        agents: await prisma.agent.count({ where: { userId: u } }),
        calls: await prisma.call.count({ where: { id: callRow.id } }),
        numbers: await prisma.phoneNumber.count({ where: { userId: u } }),
        subVobiz: await prisma.vobizSubAccount.count({ where: { userId: u } }),
        team: await prisma.teamMember.count({ where: { memberId: u } }),
        payments: await prisma.paymentTransaction.count({ where: { userId: u } }),
        invoices: await prisma.invoice.count({ where: { userId: u } }),
        ledger: await prisma.minutesLedger.count({ where: { userId: u } }).catch(() => 0),
        proformas: await prisma.proformaInvoice.count({ where: { userId: u } }),
        links: await prisma.paymentLink.count({ where: { userId: u } }),
        plans: await prisma.planCatalog.count({ where: { customerUserId: u } }),
        profile: await prisma.customerAdminProfile.count({ where: { userId: u } }),
        notes: await prisma.customerNote.count({ where: { userId: u } }),
        followUps: await prisma.followUp.count({ where: { userId: u } }),
        alerts: await prisma.systemAlert.count({ where: { userId: u } }),
        receipts: await prisma.notificationReceipt.count({ where: { userId: u } }),
        kycMail: await prisma.kycEmailLog.count({ where: { userId: u } }),
        support: await prisma.supportSession.count({ where: { customerId: u } }),
        orders: await prisma.phoneNumberOrder.count({ where: { userId: u } }),
        usage: await prisma.geminiUsageEvent.count({ where: { userId: u } }),
        reviewCases: (await prisma.systemAlert.findMany({ where: { userId: null, type: 'PAYMENT_REVIEW' } })).filter((a) => (a.metadata || '').includes(`pay_t2_${RUN}`)).length,
      };
      for (const [k, v] of Object.entries(left)) assert.strictEqual(v, 0, `${k} left behind: ${v}`);
      const voided = await prisma.voidedPayment.findUnique({ where: { paymentId: `pay_t2_${RUN}` } });
      assert.ok(voided && voided.orderId === `order_t2_${RUN}`, 'payment remembered as deleted');
      assert.ok(fp.invoice, 'the account had an invoice before');
      const audit = await prisma.adminAuditLog.findFirst({ where: { action: 'data:test_account_delete', targetId: u } });
      assert.ok(audit && audit.staffId === OWNER.id && audit.before.email === `e2e-${RUN}@example.org` && audit.before.carrierSubAccounts.length === 2, 'audited with what was deleted');
      // The real account it shared a team with is untouched.
      assert.strictEqual(await prisma.user.count({ where: { id: realB } }), 1);
    });

    await test('T3 refusals: no DELETE, no reason, too many, bad id; platform owner and staff login skipped', async () => {
      const rej = async (input, code) => {
        try { await cleanup.deleteTestAccounts(input, ctx); } catch (e) { assert.strictEqual(e.code, code, e.message); assert.strictEqual(e.status, 400); return; }
        throw new Error(`expected ${code}`);
      };
      await rej({ userIds: [realB], confirm: 'delete', reason: 'x'.repeat(10) }, 'CONFIRM_REQUIRED');
      await rej({ userIds: [realB], confirm: 'DELETE', reason: 'no' }, 'REASON_REQUIRED');
      await rej({ userIds: [], ...ok }, 'NOTHING_SELECTED');
      await rej({ userIds: Array.from({ length: 26 }, () => crypto.randomUUID()), ...ok }, 'TOO_MANY');
      await rej({ userIds: ['../etc'], ...ok }, 'INVALID_ID');
      const res = await cleanup.deleteTestAccounts({ userIds: [platform, staffLogin], ...ok }, ctx);
      assert.deepStrictEqual(res.results.map((r) => r.outcome), ['skipped', 'skipped']);
      assert.strictEqual(await prisma.user.count({ where: { id: { in: [platform, staffLogin] } } }), 2, 'never deleted');
      assert.ok(!loginsDeleted.includes(platform) && !loginsDeleted.includes(staffLogin));
    });

    await test('T4 a number in cool-off keeps the whole account; the owner is told when to retry', async () => {
      const u = await newUser(`demo-${RUN}@example.com`);
      const num = `+9181${RUN.replace(/\D/g, '').padEnd(8, '2').slice(0, 8)}`;
      await prisma.phoneNumber.create({ data: { phoneNumber: num, userId: u, countryCode: 'IN', telephonyProvider: 'vobiz' } });
      coolOff = new Set([num]);
      const r = (await cleanup.deleteTestAccounts({ userIds: [u], ...ok }, ctx)).results[0];
      coolOff = new Set();
      assert.strictEqual(r.outcome, 'skipped');
      assert.ok(/cool-off/.test(r.detail) && /2026-12-27/.test(r.detail), r.detail);
      assert.strictEqual(await prisma.user.count({ where: { id: u } }), 1);
      assert.strictEqual(await prisma.phoneNumber.count({ where: { phoneNumber: num } }), 1, 'number kept on record');
      assert.ok(!loginsDeleted.includes(u), 'login kept');
    });

    await test('T5 login removal fails: account data kept and the reason shown', async () => {
      const u = await newUser(`qa-${RUN}@example.net`);
      loginFails = new Set([u]);
      const r = (await cleanup.deleteTestAccounts({ userIds: [u], ...ok }, ctx)).results[0];
      loginFails = new Set();
      assert.strictEqual(r.outcome, 'failed');
      assert.ok(/login could not be removed/.test(r.detail));
      assert.strictEqual(await prisma.user.count({ where: { id: u } }), 1);
    });

    await test('T6 a deleted payment never comes back (plan fulfilment, number redeem, review case, reconcile)', async () => {
      const u = await newUser(`trial-${RUN}@example.com`);
      const before = (await prisma.user.findUnique({ where: { id: u } })).minutesRemainingSeconds;
      const again = await fulfillPlanPurchase({ userId: u, orderId: `order_t2_${RUN}`, paymentId: `pay_t2_${RUN}`, planKey: 'starter', source: 'self_serve' });
      assert.strictEqual(again.isIdempotent, true);
      assert.strictEqual(again.voided, true);
      assert.strictEqual(await prisma.paymentTransaction.count({ where: { paymentId: `pay_t2_${RUN}` } }), 0, 'not recorded again');
      assert.strictEqual((await prisma.user.findUnique({ where: { id: u } })).minutesRemainingSeconds, before, 'no minutes');
      const issue = await reportPaymentIssue({ userId: u, paymentId: `pay_t2_${RUN}`, orderId: `order_t2_${RUN}`, amountInr: 1, reason: 'x', source: 'reconciliation' });
      assert.strictEqual(issue.created, false);
      await assert.rejects(new BillingService().redeemNumberPayment({ userId: u, orderId: `order_t2_${RUN}`, paymentId: `pay_t2_${RUN}`, signature: 'x', numberRef: 'n' }), (e) => e.code === 'PAYMENT_ALREADY_REDEEMED' || /signature|verif/i.test(e.message));
      gwPayments.splice(0, gwPayments.length, { id: `pay_t2_${RUN}`, order_id: `order_t2_${RUN}`, amount: 49900, currency: 'INR', status: 'captured', created_at: Math.floor(Date.now() / 1000) - 7200 });
      const rep = await runPaymentReconciliation({ lookbackHours: 48 });
      assert.strictEqual(rep.fulfilled, 0, JSON.stringify(rep));
      assert.strictEqual(await prisma.paymentTransaction.count({ where: { paymentId: `pay_t2_${RUN}` } }), 0, 'reconcile did not bring it back');
      gwPayments.splice(0);
    });

    await test('T7 delete trial payments of a real account: money records gone, account kept, revenue drops, numbers never reused', async () => {
      const p1 = await fulfillPlanPurchase({ userId: realB, orderId: `order_t7a_${RUN}`, paymentId: `pay_t7a_${RUN}`, planKey: 'starter', source: 'self_serve' });
      const p2 = await fulfillPlanPurchase({ userId: realB, orderId: `order_t7b_${RUN}`, paymentId: `pay_t7b_${RUN}`, planKey: 'starter', source: 'self_serve' });
      const p3 = await fulfillPlanPurchase({ userId: realB, orderId: `order_t7c_${RUN}`, paymentId: `pay_t7c_${RUN}`, planKey: 'starter', source: 'self_serve' });
      await reportPaymentIssue({ userId: realB, paymentId: `pay_t7b_${RUN}`, orderId: `order_t7b_${RUN}`, amountInr: 1, reason: 'case', source: 'reconciliation' });
      const minutes = (await prisma.user.findUnique({ where: { id: realB } })).minutesRemainingSeconds;
      const revBefore = await paymentSummary({});
      const list = await cleanup.listCleanupPayments({ q: `pay_t7b_${RUN}` });
      assert.strictEqual(list.rows.length, 1);
      assert.strictEqual(list.rows[0].customer.id, realB);
      const res = await cleanup.deleteTestPayments({ paymentIds: [p2.paymentTransaction.id], ...ok }, ctx);
      assert.strictEqual(res.deleted, 1);
      assert.strictEqual(await prisma.paymentTransaction.count({ where: { id: p2.paymentTransaction.id } }), 0);
      assert.strictEqual(await prisma.invoice.count({ where: { id: p2.invoice.id } }), 0, 'its invoice deleted');
      assert.strictEqual(await prisma.invoice.count({ where: { id: { in: [p1.invoice.id, p3.invoice.id] } } }), 2, 'other invoices kept');
      assert.ok(await prisma.voidedPayment.findUnique({ where: { paymentId: `pay_t7b_${RUN}` } }));
      const cases = (await prisma.systemAlert.findMany({ where: { userId: null, type: 'PAYMENT_REVIEW' } })).filter((a) => (a.metadata || '').includes(`pay_t7b_${RUN}`));
      assert.strictEqual(cases.length, 0, 'review case removed');
      assert.strictEqual((await prisma.user.findUnique({ where: { id: realB } })).minutesRemainingSeconds, minutes, 'account keeps its minutes');
      const revAfter = await paymentSummary({});
      assert.ok(Math.abs(revBefore.totals.gross - revAfter.totals.gross - Number(p2.paymentTransaction.amount)) < 0.01, `revenue drops by the deleted payment: ${revBefore.totals.gross} -> ${revAfter.totals.gross}`);
      assert.strictEqual(revBefore.totals.count - revAfter.totals.count, 1);
      assert.ok(await prisma.adminAuditLog.findFirst({ where: { action: 'data:test_payment_delete', targetId: p2.paymentTransaction.id } }), 'audited');
      // The next invoice number continues after the highest one (a deleted one is never reissued).
      const highest = Number(p3.invoice.invoiceNumber.slice(-4));
      const next = await prisma.$transaction((tx) => nextTaxInvoiceNumber(tx));
      assert.strictEqual(Number(next.slice(-4)), highest + 1, `${next} after ${p3.invoice.invoiceNumber}`);
    });

    await test('T8 routes: owner only; answers in the json.data envelope', async () => {
      assert.strictEqual(hasPermission('owner', 'data:test_cleanup'), true);
      for (const role of ['admin', 'finance', 'sales', 'support']) assert.strictEqual(hasPermission(role, 'data:test_cleanup'), false, role);
      const list = await call(handlerOf(adminCleanupRouter, 'get', '/accounts'), { query: { filter: 'all', q: RUN }, staff: OWNER });
      assert.strictEqual(list.statusCode, 200);
      assert.ok(Array.isArray(list.body.data.rows));
      const pays = await call(handlerOf(adminCleanupRouter, 'get', '/payments'), { query: {}, staff: OWNER });
      assert.strictEqual(pays.statusCode, 200);
      assert.ok(typeof pays.body.data.totalAmountInr === 'number');
      const bad = await call(handlerOf(adminCleanupRouter, 'post', '/accounts/delete'), { body: { userIds: [realB], confirm: 'yes', reason: 'reason here' }, staff: OWNER });
      assert.strictEqual(bad.statusCode, 400);
      assert.strictEqual(bad.body.error, 'CONFIRM_REQUIRED');
      const layer = adminCleanupRouter.stack.find((l) => l.route && l.route.path === '/accounts/delete');
      assert.ok(layer.route.stack.length >= 2, 'requireStaff guards the route');
    });
    await test('T9 delete one customer: typed email, reason, payments tick; protected and cool-off refused; then everything gone', async () => {
      const pv = await cleanup.customerDeletePreview(realB);
      assert.strictEqual(pv.email, `asha.rao.${RUN}@gmail.com`);
      assert.strictEqual(pv.payments.count, 2, 'two trial payments left from T7');
      assert.ok(pv.payments.amountInr > 0);
      assert.strictEqual(pv.protected, null);
      const rej = async (id, input, status, code) => {
        try { await cleanup.deleteCustomerAccount(id, input, ctx); } catch (e) { assert.strictEqual(e.code, code, e.message); assert.strictEqual(e.status, status); return e; }
        throw new Error(`expected ${code}`);
      };
      const good = { confirmEmail: pv.email.toUpperCase(), reason: 'customer asked to close the account', deletePayments: true };
      await rej(realB, { ...good, confirmEmail: 'someone@else.com' }, 400, 'CONFIRM_REQUIRED');
      await rej(realB, { ...good, reason: 'no' }, 400, 'REASON_REQUIRED');
      await rej(realB, { ...good, deletePayments: false }, 400, 'PAYMENTS_ACK_REQUIRED');
      await rej('../etc', good, 404, 'NOT_FOUND');
      await rej(crypto.randomUUID(), good, 404, 'NOT_FOUND');
      const pp = await cleanup.customerDeletePreview(platform);
      assert.ok(/platform owner/.test(pp.protected));
      await rej(platform, { ...good, confirmEmail: pp.email }, 409, 'PROTECTED_ACCOUNT');
      await rej(staffLogin, { ...good, confirmEmail: ownerStaff.email }, 409, 'PROTECTED_ACCOUNT');
      assert.strictEqual(await prisma.user.count({ where: { id: { in: [realB, platform, staffLogin] } } }), 3, 'nothing deleted by a refusal');
      // A number in cool-off: refused with the date, nothing deleted.
      const c = await newUser(`priya.${RUN}@acme.in`);
      const num = `+9182${RUN.replace(/\D/g, '').padEnd(8, '3').slice(0, 8)}`;
      await prisma.phoneNumber.create({ data: { phoneNumber: num, userId: c, countryCode: 'IN', telephonyProvider: 'vobiz' } });
      coolOff = new Set([num]);
      const e = await rej(c, { confirmEmail: `priya.${RUN}@acme.in`, reason: 'closing the account' }, 409, 'NOT_DELETED');
      coolOff = new Set();
      assert.ok(/cool-off/.test(e.message) && /2026-12-27/.test(e.message), e.message);
      assert.strictEqual(await prisma.user.count({ where: { id: c } }), 1);
      // The real delete.
      const agent = await prisma.agent.create({ data: { userId: realB, name: 'Agent' } });
      await prisma.vobizSubAccount.create({ data: { userId: realB, authId: `SA_T9_${RUN}`, authToken: 'x' } });
      const out = await cleanup.deleteCustomerAccount(realB, good, ctx);
      assert.strictEqual(out.outcome, 'deleted');
      assert.deepStrictEqual(out.carrierSubAccounts, [{ carrier: 'Vobiz', id: `SA_T9_${RUN}` }], 'sub-account listed for manual delete');
      assert.strictEqual(await prisma.user.count({ where: { id: realB } }), 0, 'account gone');
      assert.strictEqual(await prisma.agent.count({ where: { id: agent.id } }), 0, 'agents gone');
      assert.strictEqual(await prisma.paymentTransaction.count({ where: { userId: realB } }), 0, 'payments gone');
      assert.strictEqual(await prisma.invoice.count({ where: { userId: realB } }), 0, 'invoices gone');
      assert.ok(await prisma.voidedPayment.findUnique({ where: { paymentId: `pay_t7a_${RUN}` } }), 'payment remembered so it never comes back');
      assert.ok(loginsDeleted.includes(realB), 'login removed');
      const audit = await prisma.adminAuditLog.findFirst({ where: { action: 'customers:delete', targetId: realB } });
      assert.ok(audit, 'audited as customers:delete');
      assert.strictEqual(audit.reason, good.reason);
      await rej(realB, good, 404, 'NOT_FOUND');
    });

    await test('T10 customer delete routes: owner and admin only; json.data envelope; errors mapped', async () => {
      for (const role of ['owner', 'admin']) assert.strictEqual(hasPermission(role, 'customers:delete'), true, role);
      for (const role of ['finance', 'sales', 'support']) assert.strictEqual(hasPermission(role, 'customers:delete'), false, role);
      const u = await newUser(`ravi.${RUN}@acme.in`);
      const pv = await call(handlerOf(adminCustomerDeleteRouter, 'get', '/:id/delete-preview'), { params: { id: u }, staff: OWNER });
      assert.strictEqual(pv.statusCode, 200);
      assert.strictEqual(pv.body.data.email, `ravi.${RUN}@acme.in`);
      const del = handlerOf(adminCustomerDeleteRouter, 'post', '/:id/delete');
      const bad = await call(del, { params: { id: u }, body: { confirmEmail: 'x@y.z', reason: 'closing it' }, staff: OWNER });
      assert.strictEqual(bad.statusCode, 400);
      assert.strictEqual(bad.body.error, 'CONFIRM_REQUIRED');
      const missing = await call(del, { params: { id: crypto.randomUUID() }, body: {}, staff: OWNER });
      assert.strictEqual(missing.statusCode, 404);
      const okRes = await call(del, { params: { id: u }, body: { confirmEmail: `ravi.${RUN}@acme.in`, reason: 'closing it' }, staff: OWNER });
      assert.strictEqual(okRes.statusCode, 200, JSON.stringify(okRes.body));
      assert.strictEqual(okRes.body.data.outcome, 'deleted');
      assert.strictEqual(await prisma.user.count({ where: { id: u } }), 0);
      for (const p of ['/:id/delete-preview', '/:id/delete']) {
        const layer = adminCustomerDeleteRouter.stack.find((l) => l.route && l.route.path === p);
        assert.ok(layer.route.stack.length >= 2, `requireStaff guards ${p}`);
      }
    });
    await test('T11 pasted emails: exact matches and not found; admin-type test accounts deletable only without numbers; owner protected', async () => {
      assert.deepStrictEqual(cleanup.emailsInText('Zero Admin\nZERO_admin_1@Example.org\tfree\nx zero_admin_1@example.org, Page 2 of 4'), ['zero_admin_1@example.org']);
      const zeroAdmin = await newUser(`zero_admin_${RUN}@claritiyvoice.com`, { accountType: 'admin', fullName: 'Zero Balance Admin' });
      const adminNum = await newUser(`admin_tester_${RUN}@claritiyvoice.com`, { accountType: 'admin', fullName: 'Founder Master Admin' });
      const num = `+9183${RUN.replace(/\D/g, '').padEnd(8, '4').slice(0, 8)}`;
      await prisma.phoneNumber.create({ data: { phoneNumber: num, userId: adminNum, countryCode: 'IN', telephonyProvider: 'vobiz' } });
      const paste = `Zero Balance Admin
ZERO_ADMIN_${RUN}@claritiyvoice.com
admin	active
0 min remaining
admin_tester_${RUN}@claritiyvoice.com
nobody-${RUN}@example.org
${ADMIN_EMAIL}
Page 2 of 4 (71 total)`;
      const m = await cleanup.matchCleanupAccounts({ text: paste });
      const byId = new Map(m.rows.map((r) => [r.id, r]));
      assert.strictEqual(m.rows.length, 3, JSON.stringify(m.rows.map((r) => r.email)));
      assert.strictEqual(byId.get(zeroAdmin).protected, null, 'admin-type test account without numbers can be deleted');
      assert.ok(/Admin-type account that holds a phone number/.test(byId.get(adminNum).protected), 'admin-type holding a number is protected');
      assert.ok(/platform owner/.test(byId.get(platform).protected), 'owner email protected');
      assert.deepStrictEqual(m.notFound, [`nobody-${RUN}@example.org`]);
      await assert.rejects(cleanup.matchCleanupAccounts({ text: 'no addresses here' }), (e) => e.code === 'NO_EMAILS' && e.status === 400);
      const route = await call(handlerOf(adminCleanupRouter, 'post', '/accounts/match'), { body: { text: paste }, staff: OWNER });
      assert.strictEqual(route.statusCode, 200);
      assert.strictEqual(route.body.data.rows.length, 3);
      const res = await cleanup.deleteTestAccounts({ userIds: [zeroAdmin, adminNum, platform], ...ok }, ctx);
      assert.deepStrictEqual(res.results.map((r) => r.outcome), ['deleted', 'skipped', 'skipped']);
      assert.strictEqual(await prisma.user.count({ where: { id: zeroAdmin } }), 0, 'admin-type test account deleted');
      assert.strictEqual(await prisma.user.count({ where: { id: { in: [adminNum, platform] } } }), 2, 'protected ones kept');
      assert.strictEqual(await prisma.phoneNumber.count({ where: { phoneNumber: num } }), 1, 'the number was not touched');
      assert.ok(!released.includes(num));
      assert.ok(/Admin-type/.test((await cleanup.customerDeletePreview(adminNum)).protected), 'Delete user refuses it too');
    });
  } finally {
    cleanup.setCleanupSeamsForTests({ release: null, deleteLogin: null, deleteFiles: null });
    email.setInvoiceEmailTransportForTests(null);
    await prisma.voidedPayment.deleteMany({ where: { staffId: OWNER.id } }).catch(() => undefined);
    await prisma.adminAuditLog.deleteMany({ where: { staffId: OWNER.id } }).catch(() => undefined);
    await prisma.invoice.deleteMany({ where: { userId: { in: userIds } } }).catch(() => undefined);
    await prisma.paymentTransaction.deleteMany({ where: { userId: { in: userIds } } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch((e) => console.error('cleanup', e.message));
    await prisma.staffUser.deleteMany({ where: { id: { in: staffIds } } }).catch(() => undefined);
  }

  console.log(`\nTest data cleanup: ${passed}/${total} passed`);
  await prisma.$disconnect();
  process.exit(passed === total ? 0 : 1);
}

main().catch(async (err) => { console.error(err); await prisma.$disconnect().catch(() => undefined); process.exit(1); });
