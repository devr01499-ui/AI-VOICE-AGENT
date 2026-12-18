require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Live case 2026-12-17: the carrier confirmed that a negative main wallet blocks number purchases.
 * Claiming the plan's included number is billed to OUR wallet, so when it is short:
 *  W1 the customer is told it is on our side and they pay nothing (never "add balance")
 *  W2 the owner gets an unowned FAILED_PROVISIONING alert (the admin console lists only those)
 *  W3 the customer's bell notice has a plain title, no internal code
 *  W4 the number slot is released (the claim can be retried once topped up)
 *  W5 a number that is really gone still asks the customer to choose another (no owner alert)
 *  W6 the failure wording maps correctly (production describeClaimFailure)
 * Production code: the real /numbers routes; only the carrier calls and sign-in are stubbed.
 * Run: npm run test:claim-wallet   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const { prisma } = require('../dist/lib/prisma');
require('../dist/services/PlatformConfigService').PlatformConfigService.overrideSwitchesForTests({ managedNumbers: true }); // covers the managed-number flow (admin switch, off by default since 2026-12-18)

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}
const uid = () => crypto.randomUUID();
const createdUsers = [];

async function paidVerifiedUser(emails) {
  const id = uid();
  createdUsers.push(id);
  const email = `cw-${id.slice(0, 8)}@claritiy-test.co.in`;
  await prisma.user.create({
    data: { id, email, fullName: 'Wallet Case', passwordHash: 'x', accountType: 'growth', accountStatus: 'active', numberLocked: false, callingBalanceMinutes: 100, minutesRemainingSeconds: 6000 },
  });
  for (const [documentType, extra] of [['pan', { panNumber: 'ABCPE1234F' }], ['aadhaar', {}]]) {
    await prisma.kycDocument.create({ data: { userId: id, documentType, status: 'verified', vobizReference: `VER_KYC${crypto.randomBytes(6).toString('hex')}`, ...extra } });
  }
  await prisma.vobizSubAccount.create({ data: { userId: id, authId: `SUB_CW_${id.slice(0, 8)}`, authToken: 't', kycMode: 'customer_use', kycStatus: 'verified', kycCallsBlocked: false } });
  emails.set(id, email);
  return id;
}

async function main() {
  console.log('\n--- NUMBER CLAIM: CARRIER WALLET SHORT ---');
  const { describeClaimFailure, CARRIER_WALLET_SHORT_MESSAGE } = require('../dist/utils/numberClaimFailure');
  const { VobizPhoneNumberService } = require('../dist/services/VobizPhoneNumberService');
  const { VobizSubAccountService } = require('../dist/services/VobizSubAccountService');
  const { supabaseClient } = require('../dist/utils/supabase');
  const { clearPaidPlanCacheForTests } = require('../dist/middleware/planValidation');

  const emails = new Map();
  const origGetUser = supabaseClient.auth.getUser;
  const origBuy = VobizPhoneNumberService.prototype.purchaseAndAssignNumber;
  const origSub = VobizSubAccountService.prototype.getOrCreateSubAccount;
  supabaseClient.auth.getUser = async (token) => {
    if (!emails.has(token)) return { data: { user: null }, error: { message: 'invalid' } };
    const now = new Date().toISOString();
    return { data: { user: { id: token, email: emails.get(token), email_confirmed_at: now, user_metadata: { email_confirmed_at: now } } }, error: null };
  };
  VobizSubAccountService.prototype.getOrCreateSubAccount = async (userId) => ({ authId: `SUB_CW_${String(userId).slice(0, 8)}` });
  let failWith = '';
  VobizPhoneNumberService.prototype.purchaseAndAssignNumber = async () => { throw new Error(failWith); };

  const app = express();
  app.use(express.json());
  app.use('/api/v2/numbers', require('../dist/routes/numbers').default);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const claim = async (u, vobizNumberId) => {
    clearPaidPlanCacheForTests();
    const r = await fetch(`${base}/api/v2/numbers/claim`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u}` },
      body: JSON.stringify({ vobizNumberId }),
    });
    return { status: r.status, body: await r.json() };
  };
  const settle = () => new Promise((r) => setTimeout(r, 300)); // alerts are written without awaiting

  try {
    const u = await paidVerifiedUser(emails);
    const numberRef = `num_cw_${uid().slice(0, 8)}`;
    failWith = 'Insufficient balance in account. Please recharge to purchase this number.';
    const { status, body } = await claim(u, numberRef);
    await settle();

    await test('W1 the customer is told it is on our side and they pay nothing', async () => {
      assert.strictEqual(body.success, false);
      assert.strictEqual(body.code, 'INSUFFICIENT_FUNDS');
      assert.strictEqual(body.retryable, false);
      assert.strictEqual(body.message, CARRIER_WALLET_SHORT_MESSAGE, `got ${status} ${JSON.stringify(body)}`);
      assert.ok(!/add balance|threshold|recharge/i.test(body.message), 'never asks the customer to add balance');
    });

    await test('W2 the owner gets an admin-console alert with the customer and number', async () => {
      const alerts = await prisma.systemAlert.findMany({ where: { userId: null, type: 'FAILED_PROVISIONING', metadata: { contains: numberRef } } });
      assert.strictEqual(alerts.length, 1, 'one unowned alert');
      assert.match(alerts[0].title, /Carrier wallet short/);
      assert.ok(alerts[0].message.includes(u) && /Top up/.test(alerts[0].message), alerts[0].message);
      await prisma.systemAlert.deleteMany({ where: { id: alerts[0].id } });
    });

    await test('W3 the customer bell notice is plain words, no internal code', async () => {
      const mine = await prisma.systemAlert.findMany({ where: { userId: u, type: 'FAILED_PROVISIONING' } });
      assert.strictEqual(mine.length, 1);
      assert.ok(!/INSUFFICIENT_FUNDS|Error:/.test(mine[0].title), mine[0].title);
      assert.ok(!/add balance|threshold/i.test(mine[0].message), mine[0].message);
    });

    await test('W4 the number slot is released so the claim can be retried after top-up', async () => {
      const after = await prisma.user.findUnique({ where: { id: u }, select: { numberLocked: true } });
      assert.strictEqual(after.numberLocked, false);
    });

    await test('W5 a number that is really gone asks the customer to choose another, no owner alert', async () => {
      const u2 = await paidVerifiedUser(emails);
      const ref2 = `num_cw_${uid().slice(0, 8)}`;
      failWith = `Number ${ref2} not found in inventory`;
      const r = await claim(u2, ref2);
      await settle();
      assert.strictEqual(r.body.code, 'NUMBER_UNAVAILABLE');
      assert.strictEqual(r.body.retryable, true);
      const ownerAlerts = await prisma.systemAlert.count({ where: { userId: null, metadata: { contains: ref2 } } });
      assert.strictEqual(ownerAlerts, 0);
    });

    await test('W6 failure wording maps correctly', async () => {
      const cases = [
        ['User Aadhaar KYC verification is pending', 'KYC_NOT_VERIFIED', false],
        ['Vobiz SubAccount creation failed', 'SUBACCOUNT_FAILED', false],
        ['Number num_1 not found in inventory', 'NUMBER_UNAVAILABLE', false],
        ['Account balance insufficient for monthly rental', 'INSUFFICIENT_FUNDS', true],
        ['Insufficient funds: purchase unavailable', 'INSUFFICIENT_FUNDS', true],
        ['Number purchased but assignment to sub-account failed', 'ASSIGNMENT_FAILED', true],
        ['Unexpected timeout connecting to upstream carrier', 'PROVIDER_ERROR', false],
      ];
      for (const [raw, code, ownerMustAct] of cases) {
        const f = describeClaimFailure(raw);
        assert.strictEqual(f.code, code, raw);
        assert.strictEqual(f.ownerMustAct, ownerMustAct, `${raw}: owner alert`);
        assert.ok(!/vobiz|plivo/i.test(f.message + f.customerTitle), `${raw}: no carrier name to the customer`);
      }
    });
  } finally {
    server.close();
    supabaseClient.auth.getUser = origGetUser;
    VobizPhoneNumberService.prototype.purchaseAndAssignNumber = origBuy;
    VobizSubAccountService.prototype.getOrCreateSubAccount = origSub;
    for (const id of createdUsers) {
      await prisma.systemAlert.deleteMany({ where: { OR: [{ userId: id }, { userId: null, metadata: { contains: id } }] } }).catch(() => {});
      await prisma.kycDocument.deleteMany({ where: { userId: id } }).catch(() => {});
      await prisma.vobizSubAccount.deleteMany({ where: { userId: id } }).catch(() => {});
      await prisma.phoneNumberOrder.deleteMany({ where: { userId: id } }).catch(() => {});
      await prisma.user.delete({ where: { id } }).catch(() => {});
    }
  }

  console.log(`\n${passed}/${total} passed`);
  if (passed !== total) process.exitCode = 1;
}

main().catch((err) => { console.error(err); process.exitCode = 1; }).finally(() => prisma.$disconnect());
