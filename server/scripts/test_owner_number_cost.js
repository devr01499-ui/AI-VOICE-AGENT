require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * TEMPORARY owner view of carrier number costs (owner 2026-12-12: "display the cost of each number
 * Vobiz is charging + monthly fee, it's for me"). Vobiz docs (account-phone-number/list-inventory-numbers,
 * purchase-from-inventory, read 2026-12-12): setup_fee one-time, monthly_fee recurring, and
 * "setup_fee + monthly_fee will be debited immediately" at purchase.
 *  C1 the cost is read exactly from the carrier fields (numbers or numeric strings); a missing,
 *     negative or unreadable value or currency is "not provided", never zero or a guess
 *  C2 GET /numbers/search adds ownerCost only for the platform owner's own account; a support view
 *     acts as the customer, so it never gets it
 *  C3 every account gets numberRate (monthly + setup, no carrier name; owner 2026-12-12 "display each
 *     number's cost per month clearly to everyone", chose "Rate + setup, included")
 * Production code: dist/services/VobizInventoryService, dist/routes/numbers against the TEST database;
 * the carrier inventory call is replaced by fixed carrier-shaped items.
 * Run: npm run test:owner-number-cost   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const express = require('express');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}

// Shaped like the documented list response items (Vobiz list-inventory-numbers example fields).
const ITEMS = [
  { id: 'n1', e164: '+918045670001', country: 'IN', region: 'Karnataka', status: 'active', provider: 'vobiz', setup_fee: 100, monthly_fee: 500, currency: 'INR', minimum_commitment_months: 0, aadhaar_verification_required: false },
  { id: 'n2', e164: '+918045670002', country: 'IN', region: 'Karnataka', status: 'active', provider: 'vobiz', setup_fee: 600, monthly_fee: 500, currency: 'INR', minimum_commitment_months: 3, aadhaar_verification_required: true },
  { id: 'n3', e164: '+918045670003', country: 'IN', region: 'Delhi', status: 'active', provider: 'vobiz', setup_fee: 500, currency: 'INR' }, // monthly fee missing
];

async function main() {
  const { prisma } = require('../dist/lib/prisma');
  require('../dist/services/PlatformConfigService').PlatformConfigService.overrideSwitchesForTests({ managedNumbers: true }); // covers the managed-number flow (admin switch, off by default since 2026-12-18)
  const { carrierCostForOwner, publicNumberRate, VobizInventoryService } = require('../dist/services/VobizInventoryService');
  const { supabaseClient } = require('../dist/utils/supabase');
  console.log('\n--- OWNER NUMBER COST (carrier price view) ---');

  await test('C1 cost comes exactly from the carrier fields; unknown values are never shown as zero', async () => {
    assert.deepStrictEqual(carrierCostForOwner(ITEMS[0]), { setupFee: 100, monthlyFee: 500, firstCharge: 600, currency: 'INR', minimumCommitmentMonths: 0 });
    assert.deepStrictEqual(carrierCostForOwner(ITEMS[1]), { setupFee: 600, monthlyFee: 500, firstCharge: 1100, currency: 'INR', minimumCommitmentMonths: 3 });
    assert.strictEqual(carrierCostForOwner(ITEMS[2]), null, 'missing monthly fee: not provided');
    assert.deepStrictEqual(carrierCostForOwner({ setup_fee: '100', monthly_fee: '499.5', currency: 'inr' }), { setupFee: 100, monthlyFee: 499.5, firstCharge: 599.5, currency: 'INR', minimumCommitmentMonths: 0 }, 'numeric strings and lower-case currency');
    assert.strictEqual(carrierCostForOwner({ setup_fee: 0.1, monthly_fee: 0.2 }).firstCharge, 0.3, 'no floating-point noise');
    assert.strictEqual(carrierCostForOwner({ setup_fee: 0, monthly_fee: 1 }).currency, 'INR', 'missing currency is INR (as the inventory reader assumes)');
    assert.strictEqual(carrierCostForOwner({ setup_fee: 0, monthly_fee: 0 }).firstCharge, 0, 'a real zero is shown as zero');
    for (const bad of [{ setup_fee: -1, monthly_fee: 500 }, { setup_fee: 'abc', monthly_fee: 500 }, { setup_fee: 100, monthly_fee: null }, { setup_fee: 100, monthly_fee: 500, currency: 'rupees' }, { setup_fee: 100, monthly_fee: 500, currency: 7 }, null]) {
      assert.strictEqual(carrierCostForOwner(bad), null, `not provided for ${JSON.stringify(bad)}`);
    }
    assert.strictEqual(carrierCostForOwner({ setup_fee: 100, monthly_fee: 500, minimum_commitment_months: 1.5 }).minimumCommitmentMonths, 0, 'a non-whole commitment is not shown');
  });

  const ids = [];
  const emails = new Map();
  const newUser = async (extra = {}) => {
    const id = crypto.randomUUID();
    const email = `oc-${id.slice(0, 8)}@claritiy-test.co.in`;
    await prisma.user.create({ data: { id, email, fullName: 'Cost Test', passwordHash: 'x', accountType: 'developer', callingBalanceMinutes: 100, minutesRemainingSeconds: 6000, ...extra } });
    ids.push(id);
    emails.set(id, email);
    return id;
  };
  const origGetUser = supabaseClient.auth.getUser;
  const origList = VobizInventoryService.prototype.getAvailableNumbers;
  supabaseClient.auth.getUser = async (token) => {
    if (!emails.has(token)) return { data: { user: null }, error: { message: 'invalid' } };
    const now = new Date().toISOString();
    return { data: { user: { id: token, email: emails.get(token), email_confirmed_at: now, user_metadata: { email_confirmed_at: now } } }, error: null };
  };
  VobizInventoryService.prototype.getAvailableNumbers = async () => ({ items: ITEMS.map((i) => ({ ...i })), total: ITEMS.length, page: 1, per_page: 20, hasMore: false });
  const app = express();
  app.use(express.json());
  app.use('/api/v2/numbers', require('../dist/routes/numbers').default);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const search = async (token) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/v2/numbers/search?country=IN&type=local`, { headers: { Authorization: `Bearer ${token}` } });
    return { status: r.status, body: await r.json() };
  };

  try {
    await test('C2 only the platform owner receives ownerCost; customers never do', async () => {
      const owner = await newUser({ accountType: 'admin' });
      const o = await search(owner);
      assert.strictEqual(o.status, 200, JSON.stringify(o.body));
      assert.deepStrictEqual(o.body.data.results.map((r) => r.ownerCost), [
        { setupFee: 100, monthlyFee: 500, firstCharge: 600, currency: 'INR', minimumCommitmentMonths: 0 },
        { setupFee: 600, monthlyFee: 500, firstCharge: 1100, currency: 'INR', minimumCommitmentMonths: 3 },
        null,
      ]);
      assert.strictEqual(o.body.data.results[0].e164, '+918045670001', 'the rest of the item is unchanged');

      const customer = await newUser();
      const c = await search(customer);
      assert.strictEqual(c.status, 200);
      assert.ok(c.body.data.results.every((r) => !('ownerCost' in r)), 'no ownerCost for customers');
    });

    await test('C3 every account gets the monthly rate and setup fee, read exactly, with no carrier name', async () => {
      assert.deepStrictEqual(publicNumberRate(ITEMS[1]), { monthlyFee: 500, setupFee: 600, currency: 'INR' });
      assert.strictEqual(publicNumberRate(ITEMS[2]), null, 'unknown monthly fee: no rate shown');
      const expected = [{ monthlyFee: 500, setupFee: 100, currency: 'INR' }, { monthlyFee: 500, setupFee: 600, currency: 'INR' }, null];
      for (const token of [await newUser(), await newUser({ accountType: 'admin' })]) {
        const r = await search(token);
        assert.deepStrictEqual(r.body.data.results.map((x) => x.numberRate), expected);
        r.body.data.results.forEach((x, i) => {
          const { numberRate: _rate, ownerCost: _cost, ...rest } = x;
          void _rate; void _cost;
          assert.deepStrictEqual(rest, ITEMS[i], 'the rest of each item is unchanged');
        });
        assert.ok(!/vobiz/i.test(JSON.stringify(r.body.data.results.map((x) => x.numberRate))), 'no carrier name in the rate');
      }
    });
  } finally {
    supabaseClient.auth.getUser = origGetUser;
    VobizInventoryService.prototype.getAvailableNumbers = origList;
    server.close();
    await prisma.user.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
  }

  console.log(`\nOwner number cost: ${passed}/${total} passed`);
  await prisma.$disconnect().catch(() => {});
  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
