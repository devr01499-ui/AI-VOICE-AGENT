require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
process.env.RAZORPAY_KEY_ID = 'rzp_test_fake_key_for_tests';
process.env.RAZORPAY_KEY_SECRET = 'test_only_checkout_secret';
/**
 * TEMPORARY client-test plan (owner 2026-12-06): "Rs 1,000 with 100 minutes and all premium
 * features, just for the client to test today; after the test we delete the option".
 * Production BillingService + PlanFulfillmentService against the local TEST database; only the
 * Razorpay gateway is a fake (same shape as test_audit_batch6).
 *  T1 checkout charges Rs 1,000 (server price) and the paid order credits 100 minutes, Enterprise tier,
 *     30-day validity, one number slot
 *  T2 the public endpoint lists it (the dashboard shows it from there); the website assistant does not
 *  T3 switched off in the admin panel it cannot be bought (the dashboard card disappears)
 * Delete this file with the plan. Run: npm run test:temp-test-plan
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
const createdUsers = [];
async function newUser() {
  const id = crypto.randomUUID();
  createdUsers.push(id);
  await prisma.user.create({ data: { id, email: `tp-${id.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Test Plan', passwordHash: 'x', accountType: 'free', callingBalanceMinutes: 0, minutesRemainingSeconds: 0, numberLocked: true } });
  return id;
}
const gw = { orders: new Map(), payments: new Map() };
const gwApi = {
  orders: {
    create: async (o) => { const id = `order_${crypto.randomBytes(7).toString('hex')}`; const order = { id, ...o, notes: o.notes || {} }; gw.orders.set(id, order); return order; },
    fetch: async (id) => gw.orders.get(id),
  },
  payments: { fetch: async (id) => gw.payments.get(id) },
};
const sign = (o, p) => crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(`${o}|${p}`).digest('hex');
function pay(order) {
  const id = `pay_${crypto.randomBytes(7).toString('hex')}`;
  gw.payments.set(id, { id, order_id: order.id, amount: order.amount, currency: 'INR', status: 'captured', notes: {}, created_at: Math.floor(Date.now() / 1000) - 60 });
  return { orderId: order.id, paymentId: id, signature: sign(order.id, id) };
}

async function main() {
  console.log('\n--- TEMPORARY TEST PLAN ---');
  const { BillingService, PaymentVerificationError } = require('../dist/services/BillingService');
  const { PlatformConfigService } = require('../dist/services/PlatformConfigService');
  const { PLAN_CONFIG, WEBSITE_PLAN_KEYS, getKbPlanLimits } = require('../dist/config/plans');
  BillingService.setRazorpayClientForTests(gwApi);

  await test('T1 Rs 1,000 at checkout; paid: 100 minutes, Enterprise features, 30 days, a number slot', async () => {
    const u = await newUser();
    const svc = new BillingService();
    const order = await svc.createPlanPurchaseOrder('Test', u);
    assert.strictEqual(order.amount, 100000, 'Rs 1,000 in paise');
    await svc.processPlanPurchase({ userId: u, ...pay(order), clientPlan: 'Test' });
    const user = await prisma.user.findUnique({ where: { id: u } });
    assert.strictEqual(user.minutesRemainingSeconds, 100 * 60);
    assert.strictEqual(user.accountType, 'enterprise');
    assert.deepStrictEqual(getKbPlanLimits(user.accountType), PLAN_CONFIG.enterprise.kbLimits, 'Enterprise knowledge-base limits');
    assert.strictEqual(user.numberLocked, false, 'may claim one number');
    assert.strictEqual(Math.round((user.planExpiresAt.getTime() - Date.now()) / 86400000), 30);
  });

  await test('T2 listed for the dashboard; never quoted by the website assistant', async () => {
    await PlatformConfigService.ensureLoaded();
    const row = PlatformConfigService.getPublicState().plans.find((p) => p.key === 'test');
    assert.ok(row, 'public state has the test plan');
    assert.strictEqual(row.price, 1000);
    assert.strictEqual(row.minutes, 100);
    assert.strictEqual(row.purchasable, true);
    assert.ok(!WEBSITE_PLAN_KEYS.includes('test'));
  });

  await test('T3 switched off in the admin panel: cannot be bought', async () => {
    const before = PLAN_CONFIG.test.purchasable;
    PLAN_CONFIG.test.purchasable = false;
    try {
      const u = await newUser();
      await assert.rejects(new BillingService().createPlanPurchaseOrder('Test', u), (e) => e instanceof PaymentVerificationError && e.code === 'PLAN_NOT_AVAILABLE');
      assert.strictEqual(PlatformConfigService.getPublicState().plans.find((p) => p.key === 'test').purchasable, false);
    } finally {
      if (before === undefined) delete PLAN_CONFIG.test.purchasable; else PLAN_CONFIG.test.purchasable = before;
    }
  });
}

main()
  .catch((err) => { console.error(err); total++; })
  .finally(async () => {
    for (const id of createdUsers) {
      for (const model of ['minutesLedger', 'invoice', 'paymentTransaction', 'auditLog', 'notification']) {
        if (prisma[model]?.deleteMany) await prisma[model].deleteMany({ where: { userId: id } }).catch(() => {});
      }
      await prisma.user.delete({ where: { id } }).catch(() => {});
    }
    await prisma.$disconnect();
    console.log(`TEMPORARY TEST PLAN: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed`);
    process.exit(passed === total ? 0 : 1);
  });
