require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Owner report 2026-12-19: "the user deletes a number from the panel; after some time it appears again".
 * Root cause: when the carrier cannot release a number yet (Vobiz holds it up to 15 days after its last
 * call), DELETE /numbers/:id keeps it as 'release_pending' and answers 202. The dashboard hid the row,
 * but GET /numbers (and /numbers/calling-config) still returned it, so it came back on the next load;
 * and the platform account could still place calls from it.
 *
 * Production route handlers and CallService against the local TEST database.
 * Run: npm run test:number-delete   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const { prisma } = require('../dist/lib/prisma');
const numbersRouter = require('../dist/routes/numbers');
const { CallService } = require('../dist/services/CallService');
const { VobizSubAccountService } = require('../dist/services/VobizSubAccountService');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`);
  }
}
/** The route's own handler (the last in its chain: auth and limiter are tested elsewhere). */
function call(method, path, userId, params = {}) {
  const layer = numbersRouter.default.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
  const handler = layer.route.stack[layer.route.stack.length - 1].handle;
  return new Promise((resolve) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ status: this.statusCode, body: b }); return this; } };
    handler({ userId, headers: {}, params }, res, (e) => resolve({ status: 500, body: String(e) }));
  });
}
const num = () => `+9180${crypto.randomInt(10_000_000, 99_999_999)}`;

async function main() {
  console.log('\n--- A DELETED NUMBER STAYS GONE ---');
  VobizSubAccountService.prototype.syncKycStatus = async () => ({ kycStatus: 'verified', isVerified: true });

  const userId = crypto.randomUUID();
  await prisma.user.create({ data: { id: userId, email: `${userId}@example.org`, fullName: 'Delete Test', passwordHash: 'x', accountType: 'starter' } });
  const kept = await prisma.phoneNumber.create({ data: { phoneNumber: num(), userId, countryCode: 'IN', telephonyProvider: 'vobiz', status: 'active', kycStatus: 'verified' } });
  // What DELETE leaves behind when the carrier is in its cool-off (test_carrier_accuracy proves that part).
  const deleted = await prisma.phoneNumber.create({ data: { phoneNumber: num(), userId, countryCode: 'IN', telephonyProvider: 'vobiz', status: 'release_pending', kycStatus: 'verified' } });

  await test('Phone Numbers list: the deleted number does not come back; the other one stays', async () => {
    const r = await call('get', '/', userId);
    assert.strictEqual(r.status, 200);
    const ids = r.body.data.map((n) => n.id);
    assert.ok(ids.includes(kept.id), 'the active number is listed');
    assert.ok(!ids.includes(deleted.id), 'the deleted (release_pending) number must not be listed');
  });

  await test('Calling Configuration list: the deleted number does not come back either', async () => {
    const r = await call('get', '/calling-config', userId);
    assert.strictEqual(r.status, 200);
    const ids = r.body.data.map((n) => n.id);
    assert.deepStrictEqual(ids, [kept.id]);
  });

  await test('the release job still finds it (the row is kept until the carrier releases it)', async () => {
    const row = await prisma.phoneNumber.findUnique({ where: { id: deleted.id } });
    assert.strictEqual(row.status, 'release_pending');
  });

  await test('a customer cannot call from a deleted number, and is told why', async () => {
    await assert.rejects(
      () => CallService.validateCallerNumber(userId, deleted.phoneNumber, false),
      (err) => JSON.stringify(err.details || err.errors || err.message).includes('was deleted and no longer places calls'),
    );
  });

  await test('the platform account cannot call from a deleted number either (it used to skip the check)', async () => {
    await assert.rejects(
      () => CallService.validateCallerNumber(userId, deleted.phoneNumber, true),
      (err) => JSON.stringify(err.details || err.errors || err.message).includes('was deleted and no longer places calls'),
    );
    const ok = await CallService.validateCallerNumber(userId, kept.phoneNumber, true);
    assert.strictEqual(ok.effectiveFromNumber, kept.phoneNumber, 'an active number still works');
  });

  console.log(`\nNUMBER DELETE: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed\n`);
  await prisma.$disconnect().catch(() => {});
  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal error in number delete tests:', err);
  process.exit(1);
});
