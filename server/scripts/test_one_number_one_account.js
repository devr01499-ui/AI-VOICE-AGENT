require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * One mobile number, one account (owner rule 2026-12-16): a contact number already on one
 * Claritiy account is never accepted for another account, whatever the email.
 * Production code against the local TEST database; the only stand-ins are a fake DNS resolver
 * and a fake Supabase getUser (the same seams the sign-up checks test uses).
 *
 *  O1  validate-signup refuses a number another account holds (409 DUPLICATE_CONTACT_NUMBER, readable text)
 *  O2  ...also when the other account stored the number in an older format (national, 0-prefixed, no +)
 *  O3  ...and when the new form types the same number in another format
 *  O4  a number nobody holds is accepted
 *  O5  sign-up metadata sent straight to the auth provider: the new account row is created, without the taken number
 *  O6  an existing account cannot sync its number to one another account holds; it keeps its own
 *  O7  an existing account keeps signing in with its own number (no lock-out, also for old duplicates)
 *  O8  staff edit in the admin console refuses a number on another account; the same account may keep its own
 *  O9  a failed database check never locks anyone out (the number is just not stored that time)
 * Run: npm run test:one-number   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const { prisma } = require('../dist/lib/prisma');
const { setEmailDnsResolverForTests } = require('../dist/utils/emailDomainCheck');
const { publicUserRouter } = require('../dist/routes/user');
const { adminRouter } = require('../dist/routes/adminRoutes');
const { requireAuth } = require('../dist/middleware/auth');
const supa = require('../dist/utils/supabase');
const { PlatformConfigService } = require('../dist/services/PlatformConfigService');
const owner = require('../dist/utils/contactNumberOwner');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err && err.stack || err}`); }
}
function handlerOf(router, method, path) {
  const layer = router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
  if (!layer) throw new Error(`route ${method.toUpperCase()} ${path} not found`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}
function call(fn, { params = {}, body = {}, staff } = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200 };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; resolve(res); return res; };
    res.setHeader = () => {};
    const req = { params, query: {}, body, headers: {}, ip: '127.0.0.1', get: () => 'test-agent', staff };
    Promise.resolve(fn(req, res, (e) => resolve({ statusCode: 'next', body: String(e && e.stack || e) })))
      .catch((e) => resolve({ statusCode: 'threw', body: String(e && e.stack || e) }));
  });
}

const RUN = crypto.randomUUID().slice(0, 8);
const DOMAIN = 'mail-ok.one-number.test-domain.in';
const fakeDns = {
  resolveMx: (d) => (d === DOMAIN ? Promise.resolve([{ exchange: `mx.${DOMAIN}`, priority: 10 }]) : Promise.reject(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }))),
  resolve4: () => Promise.reject(Object.assign(new Error('ENODATA'), { code: 'ENODATA' })),
  resolve6: () => Promise.reject(Object.assign(new Error('ENODATA'), { code: 'ENODATA' })),
};
/** A fresh Indian mobile number nobody in the test database holds. */
function freshMobile() {
  return `9${String(crypto.randomInt(0, 1e9)).padStart(9, '0')}`;
}
const users = [];
async function newUser(contactNumber) {
  const id = crypto.randomUUID();
  users.push(id);
  await prisma.user.create({ data: { id, email: `one-${id.slice(0, 8)}@${DOMAIN}`, fullName: 'One Number Test', passwordHash: 'x', accountType: 'free', contactNumber } });
  return id;
}

async function main() {
  console.log('\n--- ONE MOBILE NUMBER, ONE ACCOUNT ---');
  setEmailDnsResolverForTests(fakeDns);
  await PlatformConfigService.ensureLoaded();
  const validate = handlerOf(publicUserRouter, 'post', '/validate-signup');
  const signupWith = (contactNumber) => call(validate, { body: { email: `new-${crypto.randomUUID().slice(0, 8)}@${DOMAIN}`, contactNumber } });

  await test('O1 validate-signup refuses a number another account holds', async () => {
    const n = freshMobile();
    await newUser(`+91${n}`);
    const r = await signupWith(n);
    assert.strictEqual(r.statusCode, 409, JSON.stringify(r.body));
    assert.strictEqual(r.body.code, 'DUPLICATE_CONTACT_NUMBER');
    assert.strictEqual(r.body.success, false);
    assert.strictEqual(r.body.error, owner.CONTACT_NUMBER_TAKEN_MESSAGE, 'the form shows readable text');
    assert.match(r.body.error, /already linked to another Claritiy account/);
    assert.doesNotMatch(JSON.stringify(r.body), /@/, 'never reveals the other account email');
  });

  await test('O2 ...also when the other account stored an older format', async () => {
    for (const make of [(n) => n, (n) => `0${n}`, (n) => `91${n}`, (n) => `+91 ${n}`, (n) => `+91-${n}`]) {
      const n = freshMobile();
      await newUser(make(n));
      const r = await signupWith(`+91${n}`);
      assert.strictEqual(r.statusCode, 409, `stored as ${make(n)}: ${JSON.stringify(r.body)}`);
    }
  });

  await test('O3 ...and when the new form types the same number another way', async () => {
    const n = freshMobile();
    await newUser(`+91${n}`);
    for (const typed of [n, `0${n}`, `+91 ${n.slice(0, 5)} ${n.slice(5)}`, `91${n}`]) {
      const r = await signupWith(typed);
      assert.strictEqual(r.statusCode, 409, `typed ${typed}`);
    }
  });

  await test('O4 a number nobody holds is accepted', async () => {
    const n = freshMobile();
    const r = await signupWith(n);
    assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.data.normalizedContactNumber, `+91${n}`);
  });

  // The auth middleware, with sign-up metadata the browser could send straight to the auth provider.
  const original = supa.supabaseClient.auth.getUser;
  const who = { id: '', email: '', number: '' };
  supa.supabaseClient.auth.getUser = async () => ({ data: { user: { id: who.id, email: who.email, email_confirmed_at: new Date().toISOString(), user_metadata: { full_name: 'One Number Test', contact_number: who.number } } }, error: null });
  const authAs = () => new Promise((resolve) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; resolve(this); return this; }, setHeader() {} };
    const now = Math.floor(Date.now() / 1000);
    const token = `x.${Buffer.from(JSON.stringify({ sub: who.id, iat: now, n: crypto.randomUUID() })).toString('base64')}.y`;
    requireAuth({ headers: { authorization: `Bearer ${token}` }, ip: '127.0.0.1', path: '/x', get: () => 'test' }, res, () => resolve({ statusCode: 'next' }));
  });

  await test('O5 a new account whose metadata carries a taken number is created without that number', async () => {
    const n = freshMobile();
    await newUser(`+91${n}`);
    who.id = crypto.randomUUID(); who.email = `meta-${who.id.slice(0, 6)}@${DOMAIN}`; who.number = `+91${n}`; users.push(who.id);
    assert.strictEqual((await authAs()).statusCode, 'next', 'the person can still sign in');
    const row = await prisma.user.findUnique({ where: { id: who.id } });
    assert.ok(row, 'account row created');
    assert.strictEqual(row.contactNumber, null, 'the taken number is not stored');
    assert.strictEqual(await prisma.user.count({ where: { contactNumber: `+91${n}` } }), 1, 'still one account with that number');
  });

  await test('O6 an existing account cannot sync its number to one another account holds', async () => {
    const mine = freshMobile();
    const theirs = freshMobile();
    await newUser(`+91${theirs}`);
    who.id = await newUser(`+91${mine}`); who.email = `one-${who.id.slice(0, 8)}@${DOMAIN}`; who.number = `+91${theirs}`;
    assert.strictEqual((await authAs()).statusCode, 'next');
    assert.strictEqual((await prisma.user.findUnique({ where: { id: who.id } })).contactNumber, `+91${mine}`, 'keeps its own number');
    assert.strictEqual((await authAs()).statusCode, 'next', 'second request (cached refusal) also signs in');
  });

  await test('O7 an account signs in with its own number, also an old duplicate pair and an old format', async () => {
    const n = freshMobile();
    const a = await newUser(`+91${n}`);
    const b = await newUser(`+91${n}`); // a duplicate from before the rule
    for (const id of [a, b]) {
      who.id = id; who.email = `one-${id.slice(0, 8)}@${DOMAIN}`; who.number = `+91${n}`;
      assert.strictEqual((await authAs()).statusCode, 'next', 'never locked out');
    }
    const legacy = freshMobile();
    who.id = await newUser(legacy); who.email = `one-${who.id.slice(0, 8)}@${DOMAIN}`; who.number = `+91${legacy}`;
    assert.strictEqual((await authAs()).statusCode, 'next');
    assert.strictEqual((await prisma.user.findUnique({ where: { id: who.id } })).contactNumber, `+91${legacy}`, 'its own older format is upgraded to E.164');
  });

  await test('O8 staff edit refuses a number on another account; the same account may keep its own', async () => {
    const edit = handlerOf(adminRouter, 'patch', '/customers/:id/account');
    const staff = { id: `owner-${RUN}`, email: `owner-${RUN}@claritiy-test.co.in`, name: 'Owner', role: 'owner', status: 'active' };
    const taken = freshMobile();
    await newUser(`+91${taken}`);
    const mine = freshMobile();
    const id = await newUser(`+91${mine}`);
    const refused = await call(edit, { params: { id }, body: { contactNumber: `0${taken}`, reason: 'Customer asked' }, staff });
    assert.strictEqual(refused.statusCode, 409, JSON.stringify(refused.body));
    assert.strictEqual(refused.body.error, 'DUPLICATE_CONTACT_NUMBER');
    assert.match(refused.body.message, /one account only/);
    assert.strictEqual((await prisma.user.findUnique({ where: { id } })).contactNumber, `+91${mine}`, 'unchanged');
    const same = await call(edit, { params: { id }, body: { contactNumber: mine, fullName: 'One Number Edited', reason: 'Name fix' }, staff });
    assert.strictEqual(same.statusCode, 200, JSON.stringify(same.body));
    await prisma.adminAuditLog.deleteMany({ where: { staffId: staff.id } }).catch(() => {});
  });

  await test('O9 a failed database check never locks anyone out', async () => {
    const realFindFirst = prisma.user.findFirst;
    prisma.user.findFirst = async () => { throw new Error('simulated database outage'); };
    try {
      who.id = crypto.randomUUID(); who.email = `down-${who.id.slice(0, 6)}@${DOMAIN}`; who.number = `+91${freshMobile()}`; users.push(who.id);
      assert.strictEqual((await authAs()).statusCode, 'next', 'still signs in');
    } finally {
      prisma.user.findFirst = realFindFirst;
    }
    assert.strictEqual((await prisma.user.findUnique({ where: { id: who.id } })).contactNumber, null, 'number not stored while unchecked');
  });

  supa.supabaseClient.auth.getUser = original;
  setEmailDnsResolverForTests(null);
  await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => {});

  console.log(`\nONE NUMBER ONE ACCOUNT: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed\n`);
  await prisma.$disconnect().catch(() => {});
  process.exit(passed === total ? 0 : 1);
}

main().catch((e) => {
  console.error('Fatal error in one-number test:', e);
  process.exit(1);
});
