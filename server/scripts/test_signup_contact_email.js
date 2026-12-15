require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Sign-up form checks (owner request 2026-12-15): a contact number from any country, checked
 * against that country's numbering plan, and an email that can really receive mail.
 * Production code against the local TEST database; the only stand-in is a fake DNS resolver
 * (the same seam as a fake carrier) so the test never depends on the network.
 *
 *  N1  any country: valid numbers become E.164; wrong lengths per country are refused
 *  N2  India keeps its rule (10-digit mobile starting 6-9) in every old format
 *  N3  validate-signup takes country + national number and returns E.164; unknown country refused
 *  E1  DNS verdicts: real MX ok; null MX, missing domain, no MX and no address = no mail; DNS failure = unknown
 *  E2  validate-signup refuses a domain that cannot receive mail, and lets a DNS failure through
 *  E3  the public list of throwaway domains is refused at sign-up (form and Google)...
 *  E4  ...but never locks out a customer who already has an account
 * Run: npm run test:signup-checks   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const { prisma } = require('../dist/lib/prisma');
const { validateContactNumber } = require('../dist/utils/contactNumber');
const { checkEmailDomain, setEmailDnsResolverForTests } = require('../dist/utils/emailDomainCheck');
const { DISPOSABLE_EMAIL_DOMAINS } = require('../dist/utils/emailNormalizer');
const { publicUserRouter } = require('../dist/routes/user');
const { requireAuth } = require('../dist/middleware/auth');
const supa = require('../dist/utils/supabase');
const { PlatformConfigService } = require('../dist/services/PlatformConfigService');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ FAIL: ${name}\n    ${err && err.stack || err}`);
  }
}

function handlerOf(router, method, path) {
  const layer = router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
  if (!layer) throw new Error(`route ${method.toUpperCase()} ${path} not found`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}
function call(fn, body) {
  return new Promise((resolve) => {
    const res = { statusCode: 200 };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; resolve(res); return res; };
    res.setHeader = () => {};
    const req = { body, headers: {}, ip: '127.0.0.1', get: () => 'test-agent' };
    Promise.resolve(fn(req, res, () => resolve({ statusCode: 'next' }))).catch((e) => resolve({ statusCode: 'threw', body: String(e && e.stack || e) }));
  });
}

const err = (code) => Object.assign(new Error(code), { code });
/** A fake DNS: zone[domain] = { mx, a, aaaa } where each is an array or an error code string. */
function fakeDns(zone) {
  const look = (domain, key) => {
    const z = zone[domain];
    if (!z) return Promise.reject(err('ENOTFOUND'));
    const v = z[key];
    if (v === undefined) return Promise.reject(err('ENODATA'));
    if (typeof v === 'string') return Promise.reject(err(v));
    return Promise.resolve(v);
  };
  return { resolveMx: (d) => look(d, 'mx'), resolve4: (d) => look(d, 'a'), resolve6: (d) => look(d, 'aaaa') };
}
const ZONE = {
  'mail-ok.test-domain.in': { mx: [{ exchange: 'mx1.mail-ok.test-domain.in', priority: 10 }] },
  'null-mx.test-domain.in': { mx: [{ exchange: '', priority: 0 }] },
  'a-only.test-domain.in': { a: ['203.0.113.5'] },
  'parked.test-domain.in': {},
  'broken-dns.test-domain.in': { mx: 'ESERVFAIL', a: 'ESERVFAIL', aaaa: 'ESERVFAIL' },
};

const users = [];

async function main() {
  console.log('\n--- SIGN-UP CONTACT NUMBER + EMAIL CHECKS ---');
  setEmailDnsResolverForTests(fakeDns(ZONE));
  await PlatformConfigService.ensureLoaded();
  const validate = handlerOf(publicUserRouter, 'post', '/validate-signup');

  await test('N1 numbers from any country become E.164; wrong lengths are refused', async () => {
    const good = [
      ['+44 7911 123456', undefined, '+447911123456'],
      ['7911 123456', 'GB', '+447911123456'],
      ['(415) 555-2671', 'US', '+14155552671'],
      ['50 123 4567', 'AE', '+971501234567'],
      ['8123 4567', 'SG', '+6581234567'],
      ['0412 345 678', 'AU', '+61412345678'],
      ['+683 4002', undefined, '+6834002'],
    ];
    for (const [input, country, e164] of good) {
      const r = validateContactNumber(input, country);
      assert.ok(r.ok, `${input} (${country}) should be accepted: ${r.error}`);
      assert.strictEqual(r.e164, e164);
    }
    for (const [input, country] of [['+44 12', undefined], ['415 555 267', 'US'], ['50 123', 'AE'], ['+1 415 555 26710', undefined], ['12345678901234', 'GB']]) {
      const r = validateContactNumber(input, country);
      assert.strictEqual(r.ok, false, `${input} (${country}) should be refused`);
      assert.ok(r.error.length > 10);
    }
  });

  await test('N2 India keeps the 10-digit 6-9 mobile rule in every old format', async () => {
    for (const good of ['9876543210', '09876543210', '919876543210', '+919876543210', '+91 98765 43210', '(+91) 98765 43210', '6000000000']) {
      const r = validateContactNumber(good);
      assert.ok(r.ok, `${good} should be accepted`);
      assert.strictEqual(r.e164, '+91' + good.replace(/\D/g, '').slice(-10));
    }
    assert.strictEqual(validateContactNumber('98765 43210', 'IN').e164, '+919876543210');
    for (const bad of ['5876543210', '1234567890', '+91 12345 67890', '+91 98765 4321', '98765x3210', '+91+9876543210', '', null]) {
      assert.strictEqual(validateContactNumber(bad).ok, false, `${JSON.stringify(bad)} should be refused`);
    }
    assert.match(validateContactNumber('2212345678', 'IN').error, /6, 7, 8 or 9/);
  });

  await test('N3 validate-signup takes country + number and returns E.164; unknown country refused', async () => {
    const email = `nc-${crypto.randomUUID().slice(0, 8)}@mail-ok.test-domain.in`;
    const ok = await call(validate, { email, contactNumber: '7911 123456', contactCountry: 'GB' });
    assert.strictEqual(ok.statusCode, 200, JSON.stringify(ok.body));
    assert.strictEqual(ok.body.data.normalizedContactNumber, '+447911123456');
    const bad = await call(validate, { email, contactNumber: '7911 123456', contactCountry: 'ZZ' });
    assert.strictEqual(bad.statusCode, 400);
    assert.strictEqual(bad.body.code, 'INVALID_CONTACT_NUMBER');
    const short = await call(validate, { email, contactNumber: '415 555 267', contactCountry: 'US' });
    assert.strictEqual(short.statusCode, 400);
    assert.strictEqual(short.body.code, 'INVALID_CONTACT_NUMBER');
  });

  await test('E1 DNS verdicts', async () => {
    assert.strictEqual(await checkEmailDomain('a@mail-ok.test-domain.in'), 'ok');
    assert.strictEqual(await checkEmailDomain('a@a-only.test-domain.in'), 'ok', 'no MX but an address: mail still delivers');
    assert.strictEqual(await checkEmailDomain('a@null-mx.test-domain.in'), 'no_mail', 'null MX');
    assert.strictEqual(await checkEmailDomain('a@nowhere.test-domain.in'), 'no_mail', 'domain does not exist');
    assert.strictEqual(await checkEmailDomain('a@parked.test-domain.in'), 'no_mail', 'no MX, no address');
    assert.strictEqual(await checkEmailDomain('a@broken-dns.test-domain.in'), 'unknown', 'DNS failure is not a verdict');
    let slow = 0;
    setEmailDnsResolverForTests({ resolveMx: () => { slow++; return new Promise(() => {}); }, resolve4: () => new Promise(() => {}), resolve6: () => new Promise(() => {}) });
    const t0 = Date.now();
    assert.strictEqual(await checkEmailDomain('a@hangs.test-domain.in'), 'unknown');
    assert.ok(Date.now() - t0 < 6000, 'a hanging DNS server is cut off');
    setEmailDnsResolverForTests(fakeDns(ZONE));
  });

  await test('E2 validate-signup refuses a domain that cannot receive mail; a DNS failure goes through', async () => {
    for (const domain of ['null-mx.test-domain.in', 'nowhere.test-domain.in', 'parked.test-domain.in']) {
      const r = await call(validate, { email: `x@${domain}`, contactNumber: '9876543210' });
      assert.strictEqual(r.statusCode, 400, domain);
      assert.strictEqual(r.body.code, 'EMAIL_DOMAIN_NO_MAIL', domain);
      assert.match(r.body.error, /cannot receive mail/);
    }
    const through = await call(validate, { email: `x-${crypto.randomUUID().slice(0, 6)}@broken-dns.test-domain.in`, contactNumber: '9876543210' });
    assert.strictEqual(through.statusCode, 200, JSON.stringify(through.body));
  });

  // A domain on the public throwaway list that is not on the short built-in list.
  const { blacklist } = require('mailchecker');
  const throwaway = [...blacklist()].find((d) => !DISPOSABLE_EMAIL_DOMAINS.has(d) && d.split('.').length === 2);

  await test('E3 the public list of throwaway domains is refused at sign-up', async () => {
    assert.ok(throwaway, 'a list-only domain exists');
    const r = await call(validate, { email: `someone@${throwaway}`, contactNumber: '9876543210' });
    assert.strictEqual(r.statusCode, 403);
    assert.strictEqual(r.body.error, 'DISPOSABLE_EMAIL_PROHIBITED');
    const sub = await call(validate, { email: `someone@mx.${throwaway}`, contactNumber: '9876543210' });
    assert.strictEqual(sub.statusCode, 403, 'subdomains of a throwaway domain too');
  });

  const original = supa.supabaseClient.auth.getUser;
  const who = { id: '', email: '' };
  supa.supabaseClient.auth.getUser = async () => ({ data: { user: { id: who.id, email: who.email, email_confirmed_at: new Date().toISOString(), user_metadata: { full_name: 'Signup Checks', contact_number: '+44 7911 123456' } } }, error: null });
  const authAs = () => new Promise((resolve) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; resolve(this); return this; }, setHeader() {} };
    const now = Math.floor(Date.now() / 1000);
    const token = `x.${Buffer.from(JSON.stringify({ sub: who.id, iat: now })).toString('base64')}.y`;
    requireAuth({ headers: { authorization: `Bearer ${token}` }, ip: '127.0.0.1', path: '/x', get: () => 'test' }, res, () => resolve({ statusCode: 'next' }));
  });

  await test('E3b a new Google account on a throwaway domain gets no workspace; a normal one keeps its foreign number', async () => {
    who.id = crypto.randomUUID(); who.email = `new-${who.id.slice(0, 6)}@${throwaway}`; users.push(who.id);
    const refused = await authAs();
    assert.strictEqual(refused.statusCode, 403);
    assert.strictEqual(refused.body.error, 'DISPOSABLE_EMAIL_PROHIBITED');
    assert.strictEqual(await prisma.user.findUnique({ where: { id: who.id } }), null, 'no account row created');

    who.id = crypto.randomUUID(); who.email = `new-${who.id.slice(0, 6)}@mail-ok.test-domain.in`; users.push(who.id);
    assert.strictEqual((await authAs()).statusCode, 'next');
    const row = await prisma.user.findUnique({ where: { id: who.id } });
    assert.strictEqual(row.contactNumber, '+447911123456', 'a valid UK number is stored in E.164');
  });

  await test('E4 a customer who already has an account is never locked out by the public list', async () => {
    who.id = crypto.randomUUID(); who.email = `old-${who.id.slice(0, 6)}@${throwaway}`; users.push(who.id);
    await prisma.user.create({ data: { id: who.id, email: who.email, fullName: 'Signup Checks', passwordHash: 'x', accountType: 'free' } });
    assert.strictEqual((await authAs()).statusCode, 'next', 'existing account still signs in');
  });

  supa.supabaseClient.auth.getUser = original;
  setEmailDnsResolverForTests(null);
  await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => {});

  console.log(`\nSIGN-UP CHECKS: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed\n`);
  await prisma.$disconnect().catch(() => {});
  process.exit(passed === total ? 0 : 1);
}

main().catch((e) => {
  console.error('Fatal error in sign-up checks test:', e);
  process.exit(1);
});
