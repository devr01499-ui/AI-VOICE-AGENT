require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Individual KYC path (PAN + Aadhaar via DigiLocker) against the carrier as documented
 * (Vobiz docs read 2026-12-12: sub-accounts/kyc/overview, create-subaccount, update-subaccount,
 * kyc/kyc-status, kyc/test-mode). Production code talks to a local fake carrier; no real carrier.
 *  I1 a verified personal PAN (4th character P/H) sets the carrier's business_type to individual/huf,
 *     so the carrier asks for PAN + Aadhaar, not company documents; company PANs are never mapped;
 *     a refused update is not retried within 6 hours
 *  I2 a number cannot be paid for or claimed until the carrier itself clears the account
 *     (kyc_calls_blocked false), even when every document shows verified
 *  I3 DigiLocker: only the session this account started can be confirmed; the return page is
 *     always our own KYC page; no undocumented fields are forwarded
 * Run: npm run test:kyc-individual   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const fs = require('fs');
const path = require('path');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}

// ── Fake carrier (documented paths only) ──────────────────────────────────────────
const MA = 'MA_TESTINDIV';
const RUN = crypto.randomBytes(4).toString('hex').toUpperCase();
let saSeq = 0;
const calls = [];
const subs = new Map(); // SA -> state
const behaviour = { putStatus: 200, digilockerVerifyStatus: 0 };
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : null;
    const url = req.url;
    calls.push({ method: req.method, url, body });
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
    let m;
    if (req.method === 'POST' && url === `/api/v1/accounts/${MA}/sub-accounts/`) {
      const sa = `SA_INDIV${RUN}${++saSeq}`;
      // Created without business_type (as production does): this fake defaults to a company type,
      // the worst case the docs leave open ("behaviour when omitted is not documented").
      subs.set(sa, { kyc_mode: body.kyc_mode, business_type: 'private_limited', personalDocsVerified: false, overall_status: 'pending', kyc_calls_blocked: true });
      return send(201, { sub_account: { auth_id: sa }, auth_credentials: { auth_id: sa, auth_token: `tok_${sa}` } });
    }
    if (req.method === 'GET' && (m = url.match(/^\/api\/v1\/sub-accounts\/([^/]+)\/kyc\/status$/))) {
      const st = subs.get(decodeURIComponent(m[1]));
      if (!st) return send(404, { error: 'not found' });
      const personal = ['individual', 'proprietorship', 'huf'].includes(st.business_type);
      // The carrier clears an account once the documents ITS business_type asks for are verified.
      const cleared = st.forceVerdict ?? (personal && st.personalDocsVerified);
      return send(200, {
        sub_account_id: m[1], kyc_mode: st.kyc_mode, business_type: st.business_type,
        overall_status: st.forceStatus || (cleared ? 'verified' : 'pending'), kyc_calls_blocked: !cleared,
        verifications: st.verifications || { pan: st.personalDocsVerified ? 'verified' : 'not_started', aadhaar: st.personalDocsVerified ? 'verified' : 'not_started', gst: 'not_started', cin: 'not_started' },
      });
    }
    if (req.method === 'PUT' && (m = url.match(new RegExp(`^/api/v1/accounts/${MA}/sub-accounts/([^/]+)$`)))) {
      if (behaviour.putStatus !== 200) return send(behaviour.putStatus, { error: 'refused' });
      const st = subs.get(decodeURIComponent(m[1]));
      if (!st) return send(404, { error: 'not found' });
      if (body.business_type) st.business_type = body.business_type;
      if (body.kyc_mode) st.kyc_mode = body.kyc_mode;
      return send(200, { message: 'updated' });
    }
    if (req.method === 'POST' && (m = url.match(/^\/api\/v1\/sub-accounts\/([^/]+)\/kyc\/digilocker\/initiate$/))) {
      return send(200, { access_request_id: `AR_${crypto.randomBytes(6).toString('hex')}`, auth_url: 'https://digilocker.example/consent' });
    }
    if (req.method === 'POST' && (m = url.match(/^\/api\/v1\/sub-accounts\/([^/]+)\/kyc\/digilocker\/verify$/))) {
      if (behaviour.digilockerVerifyStatus) return send(behaviour.digilockerVerifyStatus, { error: 'not available' });
      return send(200, { status: 'verified' });
    }
    return send(404, { error: `unhandled ${req.method} ${url}` });
  });
});

async function main() {
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  process.env.VOBIZ_API_URL = `http://127.0.0.1:${fake.address().port}`;
  process.env.VOBIZ_AUTH_ID = MA;
  process.env.VOBIZ_AUTH_TOKEN = 'test_only_master_token';
  process.env.FRONTEND_URL = 'https://www.claritiy.com';
  const { prisma } = require('../dist/lib/prisma');
  require('../dist/services/PlatformConfigService').PlatformConfigService.overrideSwitchesForTests({ managedNumbers: true }); // covers the managed-number flow (admin switch, off by default since 2026-12-18)
  const { env } = require('../dist/config/env');
  env.FRONTEND_URL = 'https://www.claritiy.com';
  const { VobizSubAccountService } = require('../dist/services/VobizSubAccountService');
  const kv = require('../dist/services/KycVerificationService');
  const kycRoutes = require('../dist/routes/kyc');
  const { supabaseClient } = require('../dist/utils/supabase');
  console.log('\n--- KYC INDIVIDUAL PATH (PAN + Aadhaar) ---');

  const created = [];
  const newUser = async (extra = {}) => {
    const id = crypto.randomUUID();
    await prisma.user.create({ data: { id, email: `ki-${id.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Individual Test', passwordHash: 'x', accountType: 'developer', callingBalanceMinutes: 100, minutesRemainingSeconds: 6000, ...extra } });
    created.push(id);
    return prisma.user.findUnique({ where: { id } });
  };
  const svc = new VobizSubAccountService();
  const putsFor = (sa) => calls.filter((c) => c.method === 'PUT' && c.url.endsWith(`/sub-accounts/${sa}`) && c.body && 'business_type' in c.body);
  const stored = (id) => prisma.vobizSubAccount.findUnique({ where: { userId: id } });
  // A verified PAN as the PAN route stores it (masked, carrier reference) plus Aadhaar via DigiLocker.
  const verifiedDocs = async (userId, pan) => {
    await prisma.kycDocument.create({ data: { userId, documentType: 'pan', status: 'verified', panNumber: pan, panType: kv.derivePanCategory(pan), vobizReference: 'VER_PANCHECK77', verifiedAt: new Date() } });
    await prisma.kycDocument.create({ data: { userId, documentType: 'aadhaar', status: 'verified', vobizReference: 'AR_DIGI7Q2X9K', verifiedAt: new Date() } });
  };

  try {
    await test('I1 PAN 4th character maps only where the entity is certain (P individual, H huf, never a company)', async () => {
      assert.strictEqual(kv.carrierBusinessTypeForPan('ABCPE1234F'), 'individual');
      assert.strictEqual(kv.carrierBusinessTypeForPan('ABCP****4F'), 'individual', 'works on the stored masked PAN');
      assert.strictEqual(kv.carrierBusinessTypeForPan('abche1234f'), 'huf');
      for (const p of ['ABCCE1234F', 'ABCFE1234F', 'ABCTE1234F', 'ABCGE1234F', '', null, '12']) {
        assert.strictEqual(kv.carrierBusinessTypeForPan(p), null, `no business type stated for ${p}`);
      }
      assert.strictEqual(kv.carrierBusinessTypeMatches('ABCP****4F', 'proprietorship'), true, 'a proprietor keeps proprietorship (same documents)');
      assert.strictEqual(kv.carrierBusinessTypeMatches('ABCP****4F', 'private_limited'), false);
      assert.strictEqual(kv.carrierBusinessTypeMatches('ABCH****4F', 'individual'), false);
      assert.strictEqual(kv.carrierBusinessTypeMatches('ABCC****4F', 'individual'), true, 'company PAN: carrier value left alone');
    });

    await test('I1 an individual with PAN + Aadhaar verified is no longer held for company documents: business_type set, carrier clears them', async () => {
      const u = await newUser();
      const sub = await svc.getOrCreateSubAccount(u.id, u.email);
      Object.assign(subs.get(sub.authId), { personalDocsVerified: true });
      await verifiedDocs(u.id, 'ABCP****4F');
      const r = await svc.refreshKyc(u.id, 'kyc_document_verified');
      const puts = putsFor(sub.authId);
      assert.strictEqual(puts.length, 1, 'one update sent');
      assert.deepStrictEqual(puts[0].body, { business_type: 'individual' }, 'only the documented field, nothing else changed');
      assert.strictEqual(r.kycStatus, 'verified', 'carrier verdict read back after the update');
      const row = await stored(u.id);
      assert.deepStrictEqual([row.kycStatus, row.kycCallsBlocked, row.businessType], ['verified', false, 'individual']);
      await svc.refreshKyc(u.id, 'kyc_poll');
      assert.strictEqual(putsFor(sub.authId).length, 1, 'nothing sent once the carrier type is right');
    });

    await test('I1 HUF PAN sets huf; company PAN and unverified or simulated PAN never send a business type', async () => {
      const h = await newUser();
      const hs = await svc.getOrCreateSubAccount(h.id, h.email);
      await verifiedDocs(h.id, 'ABCH****4F');
      await svc.refreshKyc(h.id, 'kyc_poll');
      assert.deepStrictEqual(putsFor(hs.authId).map((c) => c.body), [{ business_type: 'huf' }]);

      const c = await newUser();
      const cs = await svc.getOrCreateSubAccount(c.id, c.email);
      subs.get(cs.authId).business_type = 'individual';
      await verifiedDocs(c.id, 'ABCC****4F');
      await svc.refreshKyc(c.id, 'kyc_poll');
      assert.strictEqual(putsFor(cs.authId).length, 0, 'a company PAN is never mapped to a legal entity type');

      const p = await newUser();
      const ps = await svc.getOrCreateSubAccount(p.id, p.email);
      await prisma.kycDocument.create({ data: { userId: p.id, documentType: 'pan', status: 'pending', panNumber: 'ABCP****4F', panType: 'personal' } });
      await svc.refreshKyc(p.id, 'kyc_poll');
      await prisma.kycDocument.updateMany({ where: { userId: p.id }, data: { status: 'verified', vobizReference: 'mock_pan_1765500000000' } });
      await svc.refreshKyc(p.id, 'kyc_poll');
      assert.strictEqual(putsFor(ps.authId).length, 0, 'only a carrier-verified PAN is used');
    });

    await test('I1 a refused update is logged for the admin and not retried within 6 hours', async () => {
      const u = await newUser();
      const sub = await svc.getOrCreateSubAccount(u.id, u.email);
      await verifiedDocs(u.id, 'ABCP****4F');
      behaviour.putStatus = 400;
      try {
        await svc.refreshKyc(u.id, 'kyc_poll');
        await svc.refreshKyc(u.id, 'kyc_poll');
      } finally { behaviour.putStatus = 200; }
      assert.strictEqual(calls.filter((c) => c.method === 'PUT' && c.url.endsWith(`/sub-accounts/${sub.authId}`)).length, 1, 'one attempt, then a pause');
      const row = await stored(u.id);
      assert.deepStrictEqual([row.kycStatus, row.kycCallsBlocked], ['pending', true], 'still blocked: never shown verified');
      const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'VobizSubAccountService.ts'), 'utf8');
      assert.ok(src.includes('[ADMIN_ALERT][VOBIZ_BUSINESS_TYPE]'), 'admin alert on refusal');
    });

    await test('I2 documents verified but the carrier has not cleared the account: number gate refuses (pending and failed messages)', async () => {
      const u = await newUser();
      const sub = await svc.getOrCreateSubAccount(u.id, u.email);
      await verifiedDocs(u.id, 'ABCP****4F');
      assert.strictEqual((await kv.checkRequiredKycDocumentsVerified(u.id)).verified, true, 'precondition: documents verified');
      let g = await kv.checkNumberPurchaseKyc(u.id);
      assert.deepStrictEqual([g.verified, g.carrierPending, g.missing], [false, true, ['Carrier approval']]);
      assert.strictEqual(g.error, kv.CARRIER_PENDING_MESSAGE);
      // The carrier is the source of truth (the gate itself starts a background re-read), so its
      // answer is changed at the fake carrier and read back through the one KYC writer.
      const st = subs.get(sub.authId);
      Object.assign(st, { forceVerdict: false, forceStatus: 'failed' });
      await new Promise((r) => setTimeout(r, 300)); // let the gate's background re-read finish
      await svc.refreshKyc(u.id, 'kyc_poll');
      g = await kv.checkNumberPurchaseKyc(u.id);
      assert.deepStrictEqual([g.verified, g.error], [false, kv.CARRIER_FAILED_MESSAGE]);
      Object.assign(st, { forceVerdict: true, forceStatus: undefined });
      await svc.refreshKyc(u.id, 'kyc_poll');
      g = await kv.checkNumberPurchaseKyc(u.id);
      assert.deepStrictEqual([g.verified, g.missing], [true, []], 'cleared by the carrier: allowed');
      await prisma.vobizSubAccount.update({ where: { id: sub.id }, data: { kycStatus: 'verified', kycCallsBlocked: true } });
      assert.strictEqual((await kv.checkNumberPurchaseKyc(u.id)).verified, false, 'calls blocked always wins');
    });

    await test('I2 missing documents still answer as before; the platform account is never judged by a sub-account', async () => {
      const u = await newUser();
      const g = await kv.checkNumberPurchaseKyc(u.id);
      assert.deepStrictEqual([g.verified, g.missing], [false, ['PAN', 'Aadhaar']]);
      const admin = await newUser({ accountType: 'admin' });
      await verifiedDocs(admin.id, 'ABCP****4F');
      assert.strictEqual((await kv.checkNumberPurchaseKyc(admin.id)).verified, true, 'main account: no sub-account verdict needed');
      const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'numbers.ts'), 'utf8');
      for (const route of ["'/create-order'", "'/purchase'", "'/claim'"]) {
        const start = src.indexOf(`router.post(${route}`);
        const block = src.slice(start, src.indexOf('router.', start + 20));
        assert.ok(block.includes('checkNumberPurchaseKyc(userId)') && !block.includes('checkRequiredKycDocumentsVerified(userId)'), `${route} uses the carrier-aware gate`);
      }
    });

    await test('I3 DigiLocker return page is always our own KYC page', async () => {
      const f = kycRoutes.digilockerReturnUrl;
      assert.strictEqual(f('https://www.claritiy.com/compliance?tab=kyc&x=1'), 'https://www.claritiy.com/compliance?tab=kyc');
      assert.strictEqual(f('https://www.claritiy.com/dashboard/compliance'), 'https://www.claritiy.com/dashboard/compliance?tab=kyc');
      for (const bad of ['https://evil.example/compliance?tab=kyc', 'https://www.claritiy.com/billing', 'javascript:alert(1)', 'https://www.claritiy.com.evil.example/compliance', '', undefined, 42, 'x'.repeat(600)]) {
        assert.strictEqual(f(bad), 'https://www.claritiy.com/compliance?tab=kyc', `falls back for ${String(bad).slice(0, 40)}`);
      }
    });

    await test('I3 DigiLocker verify confirms only the session this account started; no undocumented fields forwarded', async () => {
      const u = await newUser();
      await svc.getOrCreateSubAccount(u.id, u.email);
      const origGetUser = supabaseClient.auth.getUser;
      supabaseClient.auth.getUser = async (token) => {
        if (token !== u.id) return { data: { user: null }, error: { message: 'invalid' } };
        const now = new Date().toISOString();
        return { data: { user: { id: u.id, email: u.email, email_confirmed_at: now, user_metadata: { email_confirmed_at: now } } }, error: null };
      };
      const app = express();
      app.use(express.json());
      app.use('/api/v2/kyc', kycRoutes.default);
      const server = http.createServer(app);
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      const base = `http://127.0.0.1:${server.address().port}/api/v2/kyc`;
      const post = async (p, body) => {
        const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.id}` }, body: JSON.stringify(body) });
        return { status: r.status, body: await r.json() };
      };
      try {
        const init = await post('/digilocker/initiate', { redirect_url: 'https://evil.example/steal', oauth_state: 'x' });
        assert.strictEqual(init.status, 200, JSON.stringify(init.body));
        const sent = calls.filter((c) => c.url.endsWith('/kyc/digilocker/initiate')).pop().body;
        assert.deepStrictEqual(sent, { redirect_url: 'https://www.claritiy.com/compliance?tab=kyc' }, 'own page only, no extra fields');
        const reqId = init.body.data.access_request_id;

        const forged = await post('/digilocker/verify', { access_request_id: 'AR_SOMEONEELSE1', linked_number: '+919999999999' });
        assert.deepStrictEqual([forged.status, forged.body.code], [400, 'DIGILOCKER_SESSION_MISMATCH']);
        assert.strictEqual(calls.filter((c) => c.url.endsWith('/kyc/digilocker/verify')).length, 0, 'refused before the carrier');
        assert.strictEqual((await prisma.kycDocument.findFirst({ where: { userId: u.id, documentType: 'aadhaar' } })).status, 'pending', 'nothing verified by a forged id');

        const ok = await post('/digilocker/verify', { access_request_id: reqId, linked_number: '+919999999999' });
        assert.deepStrictEqual([ok.status, ok.body.data.status], [200, 'verified'], JSON.stringify(ok.body));
        const verifyBody = calls.filter((c) => c.url.endsWith('/kyc/digilocker/verify')).pop().body;
        assert.deepStrictEqual(verifyBody, { access_request_id: reqId }, 'documented field only');
      } finally {
        supabaseClient.auth.getUser = origGetUser;
        server.close();
      }
    });

    // ── Hosted KYC (live client 2026-12-15): documents verified only on the carrier's page ──
    await test('H1 hosted KYC: carrier-verified PAN + Aadhaar with no record of ours become verified records; the number gate opens', async () => {
      const u = await newUser();
      const sub = await svc.getOrCreateSubAccount(u.id, u.email);
      const st = subs.get(sub.authId);
      st.business_type = 'individual';
      st.personalDocsVerified = true; // done on the hosted page: nothing written on our side
      assert.strictEqual(await prisma.kycDocument.count({ where: { userId: u.id } }), 0, 'no record before');
      await svc.refreshKyc(u.id, 'kyc_webhook');
      const docs = await prisma.kycDocument.findMany({ where: { userId: u.id } });
      const pan = docs.find((d) => d.documentType === 'pan');
      const aad = docs.find((d) => d.documentType === 'aadhaar');
      assert.ok(pan && pan.status === 'verified' && pan.panType === 'personal' && !pan.panNumber, `PAN record: ${JSON.stringify(pan)}`);
      assert.ok(aad && aad.status === 'verified', `Aadhaar record: ${JSON.stringify(aad)}`);
      assert.ok(!kv.isMockVobizReference(pan.vobizReference) && !kv.isMockVobizReference(aad.vobizReference), 'live references');
      assert.ok(!docs.some((d) => d.documentType === 'gst'), 'nothing invented for a document the carrier did not verify');
      const g = await kv.checkNumberPurchaseKyc(u.id);
      assert.strictEqual(g.verified, true, JSON.stringify(g));
      // A second refresh changes nothing (idempotent).
      await svc.refreshKyc(u.id, 'kyc_poll');
      assert.strictEqual(await prisma.kycDocument.count({ where: { userId: u.id } }), 2);
    });

    await test('H1b hosted KYC for a company: PAN (company) + GST records created; Aadhaar not required', async () => {
      const u = await newUser();
      const sub = await svc.getOrCreateSubAccount(u.id, u.email);
      const st = subs.get(sub.authId);
      st.business_type = 'private_limited';
      st.forceVerdict = true;
      st.verifications = { pan: 'verified', gst: 'verified', aadhaar: 'not_started', cin: 'not_started' };
      await svc.refreshKyc(u.id, 'kyc_webhook');
      const pan = await prisma.kycDocument.findFirst({ where: { userId: u.id, documentType: 'pan' } });
      assert.strictEqual(pan && pan.panType, 'company');
      assert.strictEqual((await prisma.kycDocument.findFirst({ where: { userId: u.id, documentType: 'gst' } }))?.status, 'verified');
      const g = await kv.checkNumberPurchaseKyc(u.id);
      assert.strictEqual(g.verified, true, JSON.stringify(g));
    });

    await test('H2 DigiLocker verify: a carrier error is not a rejection; an approved Aadhaar is never downgraded', async () => {
      const u = await newUser();
      const sub = await svc.getOrCreateSubAccount(u.id, u.email);
      const origGetUser = supabaseClient.auth.getUser;
      supabaseClient.auth.getUser = async (token) => {
        if (token !== u.id) return { data: { user: null }, error: { message: 'invalid' } };
        const now = new Date().toISOString();
        return { data: { user: { id: u.id, email: u.email, email_confirmed_at: now, user_metadata: { email_confirmed_at: now } } }, error: null };
      };
      const app = express();
      app.use(express.json());
      app.use('/api/v2/kyc', kycRoutes.default);
      const server = http.createServer(app);
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      const base = `http://127.0.0.1:${server.address().port}/api/v2/kyc`;
      const post = async (p, body) => {
        const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.id}` }, body: JSON.stringify(body) });
        return { status: r.status, body: await r.json() };
      };
      try {
        const init = await post('/digilocker/initiate', {});
        const reqId = init.body.data.access_request_id;
        // The carrier does not answer the check (as the live carrier did for this customer).
        behaviour.digilockerVerifyStatus = 404;
        const err = await post('/digilocker/verify', { access_request_id: reqId });
        assert.deepStrictEqual([err.status, err.body.outcome, err.body.canFallbackHosted], [502, 'error', true], JSON.stringify(err.body));
        assert.strictEqual((await prisma.kycDocument.findFirst({ where: { userId: u.id, documentType: 'aadhaar' } })).status, 'pending', 'not recorded as a rejection');
        // Then she finishes on the hosted page and the carrier approves her.
        const st = subs.get(sub.authId);
        st.business_type = 'individual';
        st.personalDocsVerified = true;
        await svc.refreshKyc(u.id, 'kyc_webhook');
        assert.strictEqual((await prisma.kycDocument.findFirst({ where: { userId: u.id, documentType: 'aadhaar' } })).status, 'verified');
        // Her page returns with the old session id: the approval stands, the carrier is not asked.
        const before = calls.filter((c) => c.url.endsWith('/kyc/digilocker/verify')).length;
        const again = await post('/digilocker/verify', { access_request_id: reqId });
        assert.deepStrictEqual([again.status, again.body.data && again.body.data.status], [200, 'verified'], JSON.stringify(again.body));
        assert.strictEqual(calls.filter((c) => c.url.endsWith('/kyc/digilocker/verify')).length, before, 'carrier not asked again');
        assert.strictEqual((await prisma.kycDocument.findFirst({ where: { userId: u.id, documentType: 'aadhaar' } })).status, 'verified', 'never downgraded');
        assert.strictEqual((await kv.checkNumberPurchaseKyc(u.id)).verified, true);
      } finally {
        behaviour.digilockerVerifyStatus = 0;
        supabaseClient.auth.getUser = origGetUser;
        server.close();
      }
    });
  } finally {
    await prisma.kycDocument.deleteMany({ where: { userId: { in: created } } }).catch(() => {});
    await prisma.vobizSubAccount.deleteMany({ where: { userId: { in: created } } }).catch(() => {});
  }

  console.log(`\nKYC individual path: ${passed}/${total} passed`);
  fake.close();
  await prisma.$disconnect().catch(() => {});
  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
