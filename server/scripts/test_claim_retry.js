require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Bundled number claim can be retried after a failure (buyer-journey audit 2026-12-05).
 * Production code path: VobizPhoneNumberService.purchaseAndAssignNumber. Only the carrier HTTP layer
 * is stubbed (inventory lookup + purchase request); sub-account and assignment run in mock mode
 * because the test-DB guard blanks the carrier keys.
 *  1. a free bundled claim that failed before anything was bought can be retried on the same number
 *  2. a PAID purchase whose order failed is still refused (refund path unchanged)
 *  3. a claim whose number was bought but not assigned is still refused (never buy twice)
 * Run: npm run test:claim-retry
 */
const assert = require('assert');
const crypto = require('crypto');
const { prisma } = require('../dist/lib/prisma');
const { VobizPhoneNumberService } = require('../dist/services/VobizPhoneNumberService');
const { VobizInventoryService } = require('../dist/services/VobizInventoryService');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.log(`  ✗ ${name}\n    ${err && err.message}`);
  }
}

const users = [];
async function makeUser() {
  const id = crypto.randomUUID();
  await prisma.user.create({ data: { id, email: `cr-${id.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Claim Retry', passwordHash: 'x', accountType: 'developer' } });
  users.push(id);
  return id;
}

const e164 = () => `+9180${Math.floor(10000000 + Math.random() * 89999999)}`;
const details = (id, number) => ({ id, e164: number, monthly_fee: 0, setup_fee: 0, currency: 'INR', country: 'IN', region: 'Karnataka', aadhaar_verification_required: false });

const origDetails = VobizInventoryService.prototype.getNumberDetails;
const hadOwnRequest = Object.prototype.hasOwnProperty.call(VobizPhoneNumberService.prototype, 'request');
const origRequest = VobizPhoneNumberService.prototype.request;

async function main() {
  console.log('\n--- CLAIM RETRY ---');
  let failLookup = false;
  let purchases = 0;
  const inventory = new Map();
  VobizInventoryService.prototype.getNumberDetails = async function (_userId, numberId) {
    if (failLookup) throw new Error('Carrier inventory request timed out');
    return details(numberId, inventory.get(numberId));
  };
  VobizPhoneNumberService.prototype.request = async function () {
    purchases++;
    return { success: true, data: {} };
  };

  await test('a free claim that failed before purchase can be retried on the same number', async () => {
    const userId = await makeUser();
    const numberId = `inv_${crypto.randomUUID().slice(0, 8)}`;
    inventory.set(numberId, e164());
    const key = `claim_${userId}_${numberId}`;
    const svc = new VobizPhoneNumberService();

    failLookup = true;
    await assert.rejects(() => svc.purchaseAndAssignNumber({ userId, idempotencyKey: key, vobizNumberId: numberId, expectedPrice: 0 }), /timed out/);
    assert.strictEqual((await prisma.phoneNumberOrder.findUnique({ where: { idempotencyKey: key } })).orderStatus, 'failed');

    failLookup = false;
    const before = purchases;
    const result = await svc.purchaseAndAssignNumber({ userId, idempotencyKey: key, vobizNumberId: numberId, expectedPrice: 0 });
    assert.strictEqual(result.phoneNumber.phoneNumber, inventory.get(numberId));
    assert.strictEqual(result.phoneNumber.status, 'active');
    assert.strictEqual(result.order.orderStatus, 'success');
    assert.strictEqual(purchases - before, 1, 'bought exactly once');
    assert.strictEqual(await prisma.phoneNumberOrder.count({ where: { userId } }), 1, 'the same order row is reused');
    assert.strictEqual(await prisma.phoneNumber.count({ where: { userId } }), 1);
  });

  await test('a paid purchase whose order failed is still refused (refund path)', async () => {
    const userId = await makeUser();
    const numberId = `inv_${crypto.randomUUID().slice(0, 8)}`;
    inventory.set(numberId, e164());
    const key = `purchase_${userId}_${numberId}`;
    await prisma.phoneNumberOrder.create({ data: { userId, internalOrganizationId: 'default', idempotencyKey: key, selectedNumber: 'pending', vobizNumberId: numberId, priceSnapshot: 500, orderStatus: 'failed' } });
    const before = purchases;
    await assert.rejects(() => new VobizPhoneNumberService().purchaseAndAssignNumber({ userId, idempotencyKey: key, vobizNumberId: numberId, expectedPrice: 500 }), /refund/);
    assert.strictEqual(purchases, before, 'nothing bought');
  });

  await test('a claim whose number was bought but not assigned is still refused (never bought twice)', async () => {
    const userId = await makeUser();
    const numberId = `inv_${crypto.randomUUID().slice(0, 8)}`;
    inventory.set(numberId, e164());
    const key = `claim_${userId}_${numberId}`;
    await prisma.phoneNumberOrder.create({ data: { userId, internalOrganizationId: 'default', idempotencyKey: key, selectedNumber: inventory.get(numberId), vobizNumberId: numberId, priceSnapshot: 0, orderStatus: 'assignment_failed' } });
    const before = purchases;
    await assert.rejects(() => new VobizPhoneNumberService().purchaseAndAssignNumber({ userId, idempotencyKey: key, vobizNumberId: numberId, expectedPrice: 0 }));
    assert.strictEqual(purchases, before, 'nothing bought');
  });
}

main()
  .catch((err) => { console.error(err); total++; })
  .finally(async () => {
    VobizInventoryService.prototype.getNumberDetails = origDetails;
    if (hadOwnRequest) VobizPhoneNumberService.prototype.request = origRequest;
    else delete VobizPhoneNumberService.prototype.request;
    for (const id of users) {
      await prisma.phoneNumber.deleteMany({ where: { userId: id } }).catch(() => {});
      await prisma.phoneNumberOrder.deleteMany({ where: { userId: id } }).catch(() => {});
      await prisma.vobizSubAccount.deleteMany({ where: { userId: id } }).catch(() => {});
      await prisma.auditLog?.deleteMany?.({ where: { workspaceOwnerId: id } }).catch(() => {});
      await prisma.user.delete({ where: { id } }).catch(() => {});
    }
    await prisma.$disconnect();
    const ok = passed === total;
    console.log(`CLAIM RETRY: ${ok ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed`);
    process.exit(ok ? 0 : 1);
  });
