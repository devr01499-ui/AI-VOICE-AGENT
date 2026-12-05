require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Vobiz KYC as documented (owner 2026-12-05: "visit the Vobiz KYC page and fix it accurately").
 * Vobiz docs read 2026-12-05: sub-accounts/kyc/kyc-session, kyc-status, onboarding-flow,
 * email-flow-webhook, partner/api/kyc-sessions.
 *  K1 the hosted KYC session sends webhook_url ("Omit it and no callbacks are sent"), https only
 *  K2 kyc_calls_blocked === false is the go-live verdict ("gate customer's 'go live' on
 *     kyc_calls_blocked === false"), whatever word overall_status uses ("verified"/"completed");
 *     failed is never verified; inherited (personal_use) KYC is never the customer's own
 *  K3 a KYC webhook that cannot be applied now is still acknowledged (a Vobiz retry repeats the
 *     same signed body, which the replay guard refuses), and the status job re-checks
 * Production code: dist/utils/kycStatus, dist/routes/kyc (hostedKycSessionBody, webhook handler),
 * dist/services/VobizSubAccountService.refreshKyc against the local TEST database; Vobiz HTTP is
 * stubbed by replacing global fetch.
 * Run: npm run test:vobiz-kyc-docs   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const { env } = require('../dist/config/env');
env.VOBIZ_AUTH_ID = 'MA_TESTKYC01';
env.VOBIZ_AUTH_TOKEN = 'test-parent-token';
const { vobizKycVerdict } = require('../dist/utils/kycStatus');
const kycModule = require('../dist/routes/kyc');
const { VobizSubAccountService } = require('../dist/services/VobizSubAccountService');
const { prisma } = require('../dist/lib/prisma');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.log(`  ✗ ${name}\n    ${err && err.message}`); }
}

const verdict = (d) => { const v = vobizKycVerdict(d); return [v.kycStatus, v.kycCallsBlocked]; };

/** The webhook route's own handler (after the signature middleware, which other suites cover). */
function webhookHandler() {
  const layer = kycModule.default.stack.find((l) => l.route && l.route.path === '/webhook/vobiz' && l.route.methods.post);
  const handles = layer.route.stack.map((s) => s.handle);
  return handles[handles.length - 1];
}
function runHandler(body) {
  return new Promise((resolve) => {
    const res = { statusCode: 200 };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; resolve(res); return res; };
    Promise.resolve(webhookHandler()({ body, headers: {}, header: () => undefined }, res, (err) => resolve({ statusCode: 'next-error', body: String(err) })))
      .catch((e) => resolve({ statusCode: 'threw', body: String(e) }));
  });
}

async function main() {
  console.log('\n--- VOBIZ KYC (DOCUMENTED BEHAVIOUR) ---');

  await test('K2: finished KYC with overall_status "completed" and calls unblocked is verified (was stuck pending)', () => {
    assert.deepStrictEqual(verdict({ kyc_mode: 'customer_use', overall_status: 'completed', kyc_calls_blocked: false }), ['verified', false]);
    assert.deepStrictEqual(verdict({ kyc_mode: 'customer_use', overall_status: 'kyc_completed', kyc_calls_blocked: false }), ['verified', false]);
  });

  await test('K2: kyc_calls_blocked is the verdict; failed and inherited KYC never pass', () => {
    assert.deepStrictEqual(verdict({ kyc_mode: 'customer_use', overall_status: 'verified', kyc_calls_blocked: false }), ['verified', false]);
    assert.deepStrictEqual(verdict({ kyc_mode: 'customer_use', overall_status: 'verified', kyc_calls_blocked: true }), ['pending', true]);
    assert.deepStrictEqual(verdict({ kyc_mode: 'customer_use', overall_status: 'pending', kyc_calls_blocked: true }), ['pending', true]);
    assert.deepStrictEqual(verdict({ kyc_mode: 'customer_use', overall_status: 'failed', kyc_calls_blocked: false }), ['failed', true], 'failed is never verified');
    assert.deepStrictEqual(verdict({ kyc_mode: 'customer_use', overall_status: 'verified' }), ['pending', true], 'no flag = not proven');
    assert.deepStrictEqual(verdict({ kyc_mode: 'personal_use', overall_status: 'verified', kyc_calls_blocked: false }), ['pending', true], 'inherited KYC is not the customer\'s');
  });

  await test('K1: the hosted session asks Vobiz for callbacks at our KYC webhook (https only)', () => {
    env.PUBLIC_URL = 'https://api.example.org/';
    const body = kycModule.hostedKycSessionBody('SA_X1');
    assert.strictEqual(body.account_auth_id, 'SA_X1');
    assert.strictEqual(body.flow_type, 'redirect');
    assert.ok(/\/dashboard\/compliance$/.test(body.redirect_url));
    assert.strictEqual(body.webhook_url, 'https://api.example.org/api/v2/kyc/webhook/vobiz');
    env.PUBLIC_URL = 'http://localhost:3001';
    assert.ok(!('webhook_url' in kycModule.hostedKycSessionBody('SA_X1')), 'no http callback URL (Vobiz requires https)');
  });

  const userId = crypto.randomUUID();
  const authId = `SA_TESTKYC_${Date.now()}`;
  await prisma.user.create({ data: { id: userId, email: `${userId}@example.org`, fullName: 'KYC Test', passwordHash: 'x', accountType: 'professional' } });
  await prisma.vobizSubAccount.create({ data: { userId, authId, authToken: 'enc', kycMode: 'customer_use', kycStatus: 'pending', kycCallsBlocked: true } });
  const realFetch = globalThis.fetch;
  try {
    await test('K2 end to end: the KYC writer stores Vobiz\'s "completed" + unblocked answer as verified', async () => {
      const seen = [];
      globalThis.fetch = async (url) => {
        seen.push(String(url));
        if (/\/kyc\/status$/.test(String(url))) {
          return new Response(JSON.stringify({ sub_account_id: authId, kyc_mode: 'customer_use', business_type: 'individual', overall_status: 'completed', kyc_calls_blocked: false, verifications: { pan: 'verified', aadhaar: 'verified', gst: 'not_started', cin: 'not_started' } }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      };
      const r = await new VobizSubAccountService().refreshKyc(userId, 'test');
      assert.ok(r, 'refresh applied');
      assert.ok(seen.some((u) => u.endsWith(`/sub-accounts/${authId}/kyc/status`)), 'documented status endpoint');
      const row = await prisma.vobizSubAccount.findUnique({ where: { userId } });
      assert.strictEqual(row.kycStatus, 'verified');
      assert.strictEqual(row.kycCallsBlocked, false);
      assert.ok(row.kycVerifiedAt);
    });

    await test('K3: a KYC webhook that cannot be applied now is acknowledged (200), never an error', async () => {
      const orig = VobizSubAccountService.prototype.refreshKyc;
      VobizSubAccountService.prototype.refreshKyc = async () => { throw new Error('carrier down'); };
      try {
        const r = await runHandler({ event: 'kyc.completed', account_auth_id: authId, session_status: 'kyc_completed' });
        assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
        assert.strictEqual(r.body && r.body.success, true);
      } finally { VobizSubAccountService.prototype.refreshKyc = orig; }
    });
  } finally {
    globalThis.fetch = realFetch;
    await prisma.vobizSubAccount.deleteMany({ where: { userId } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: userId } }).catch(() => {});
  }

  console.log(`VOBIZ KYC DOCS: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed`);
  await prisma.$disconnect().catch(() => {});
  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => { console.error('Fatal error in Vobiz KYC tests:', err); process.exit(1); });
