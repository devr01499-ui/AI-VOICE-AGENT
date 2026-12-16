require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Customer links never point at a dead site (live client 2026-12-16): FRONTEND_URL on Render named
 * an old, deleted Vercel deployment, so the carrier's KYC page sent the customer to
 * "404 DEPLOYMENT_NOT_FOUND". In production only our own domain is used for links and redirects.
 * Production code only (dist). Run: npm run test:site-url   (part of npm run test:security)
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}

const STALE = 'https://ai-voice-agent-kohl-alpha.vercel.app';

async function main() {
  const { resolveSiteUrl, siteUrl, CANONICAL_SITE_URL } = require('../dist/utils/siteUrl');
  const { env } = require('../dist/config/env');
  const kyc = require('../dist/routes/kyc');

  await test('production: an old Vercel deployment (or anything not ours) is replaced by the canonical site', async () => {
    assert.deepStrictEqual(resolveSiteUrl(STALE, 'production'), { url: CANONICAL_SITE_URL, rejected: true });
    for (const bad of ['', 'not a url', 'http://www.claritiy.com', 'https://www.claritiy.com.evil.example', 'https://evil.example']) {
      assert.strictEqual(resolveSiteUrl(bad, 'production').url, CANONICAL_SITE_URL, bad);
    }
  });

  await test('production: our own domain is kept (trailing slash and case normalised)', async () => {
    assert.deepStrictEqual(resolveSiteUrl('https://www.claritiy.com/', 'production'), { url: 'https://www.claritiy.com', rejected: false });
    assert.strictEqual(resolveSiteUrl('https://Claritiy.com', 'production').url, 'https://claritiy.com');
  });

  await test('development and tests keep the configured local site', async () => {
    assert.strictEqual(resolveSiteUrl('http://localhost:5173/', 'development').url, 'http://localhost:5173');
    assert.strictEqual(resolveSiteUrl('', 'test').url, CANONICAL_SITE_URL);
  });

  await test('with the stale setting in production, the carrier KYC and DigiLocker returns open our live site', async () => {
    const saved = { NODE_ENV: env.NODE_ENV, FRONTEND_URL: env.FRONTEND_URL };
    try {
      env.NODE_ENV = 'production';
      env.FRONTEND_URL = STALE;
      assert.strictEqual(siteUrl(), CANONICAL_SITE_URL);
      assert.strictEqual(kyc.hostedKycSessionBody('SA_TESTSITE1').redirect_url, 'https://www.claritiy.com/dashboard/compliance');
      assert.strictEqual(kyc.digilockerReturnUrl(undefined), 'https://www.claritiy.com/compliance?tab=kyc');
    } finally {
      env.NODE_ENV = saved.NODE_ENV;
      env.FRONTEND_URL = saved.FRONTEND_URL;
    }
  });

  await test('no customer redirect is built from FRONTEND_URL directly any more', async () => {
    const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
    assert.ok(!src('routes/calendar.ts').includes('${env.FRONTEND_URL}/dashboard'), 'calendar returns');
    assert.ok(!/env\.FRONTEND_URL \|\| 'https:\/\/www\.claritiy\.com'/.test(src('routes/kyc.ts')), 'KYC returns');
    assert.ok(!src('routes/adminRoutes.ts').includes("String(env.FRONTEND_URL || '')"), 'support-view links');
  });

  console.log(`\nSite URL: ${passed}/${total} passed`);
  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
