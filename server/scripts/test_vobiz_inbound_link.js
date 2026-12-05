require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Inbound calls on Vobiz numbers (buyer-journey audit 2026-12-05): a bought number is attached to
 * Claritiy's inbound application so calls to it reach /api/v2/webhooks/vobiz/answer.
 * Production code: dist/services/VobizInboundLinkService. Only the carrier HTTP layer (fetch) is
 * stubbed, answering like the documented Vobiz endpoints (Application list/create/update,
 * numbers/{number}/application).
 * Run: npm run test:vobiz-inbound-link
 */
const assert = require('assert');
const crypto = require('crypto');
const { prisma } = require('../dist/lib/prisma');
const { env } = require('../dist/config/env');
const svc = require('../dist/services/VobizInboundLinkService');

const PUBLIC = 'https://api.claritiy-test.example';
const API = 'https://api.vobiz.test';

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.log(`  ✗ ${name}\n    ${err && err.message}`); }
}

// ── Fake carrier ──
let apps = [];
let attachStatus = 200;
let calls = [];
const realFetch = global.fetch;
global.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const method = (init.method || 'GET').toUpperCase();
  const body = init.body ? JSON.parse(init.body) : undefined;
  calls.push({ method, path: u.pathname, body, auth: init.headers && init.headers['X-Auth-ID'] });
  const reply = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  if (method === 'GET' && /\/api\/v1\/Account\/MA_TEST\/Application\/$/.test(u.pathname)) return reply(200, { meta: { total_count: apps.length }, objects: apps });
  if (method === 'POST' && /\/api\/v1\/Account\/MA_TEST\/Application\/$/.test(u.pathname)) {
    const app = { app_id: `app_${apps.length + 1}`, sub_account: null, ...body };
    apps.push(app);
    return reply(201, { api_id: 'x', app_id: app.app_id, message: 'created' });
  }
  const upd = u.pathname.match(/\/api\/v1\/Account\/MA_TEST\/Application\/([^/]+)\/$/);
  if (method === 'POST' && upd) {
    const app = apps.find((a) => a.app_id === upd[1]);
    if (!app) return reply(404, { error: 'Application not found' });
    Object.assign(app, body);
    return reply(200, { message: 'changed' });
  }
  if (method === 'POST' && /\/api\/v1\/Account\/MA_TEST\/numbers\/%2B\d+\/application$/.test(u.pathname)) {
    if (attachStatus !== 200) return reply(attachStatus, { error: 'not_found' });
    return reply(200, { message: 'Number attached to application' });
  }
  return reply(404, { error: 'unexpected test route', path: u.pathname });
};

function configure({ publicUrl = PUBLIC, appId = '' } = {}) {
  env.VOBIZ_AUTH_ID = 'MA_TEST';
  env.VOBIZ_AUTH_TOKEN = 'tok_test';
  env.VOBIZ_API_URL = API;
  env.PUBLIC_URL = publicUrl;
  if (appId) process.env.VOBIZ_APPLICATION_ID = appId; else delete process.env.VOBIZ_APPLICATION_ID;
  svc.resetInboundLinkCacheForTests();
  calls = [];
}

const users = [];
async function customerNumber({ accountType = 'developer', provider = 'vobiz', status = 'active' } = {}) {
  const id = crypto.randomUUID();
  await prisma.user.create({ data: { id, email: `il-${id.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Inbound Link', passwordHash: 'x', accountType } });
  users.push(id);
  return prisma.phoneNumber.create({ data: { userId: id, phoneNumber: `+9180${Math.floor(10000000 + Math.random() * 89999999)}`, countryCode: 'IN', telephonyProvider: provider, status } });
}
const attachCalls = () => calls.filter((c) => c.path.endsWith('/application'));

async function main() {
  console.log('\n--- VOBIZ INBOUND LINK ---');

  await test('a new number: the inbound application is created with our answer/hangup URLs and the number is attached', async () => {
    configure(); apps = [];
    const n = await customerNumber();
    assert.strictEqual(await svc.linkVobizNumberForInbound(n.id), true);
    const created = calls.find((c) => c.method === 'POST' && c.path.endsWith('/Application/'));
    assert.ok(created, 'application created');
    assert.strictEqual(created.body.app_name, 'claritiy_inbound');
    assert.strictEqual(created.body.answer_url, `${PUBLIC}/api/v2/webhooks/vobiz/answer`);
    assert.strictEqual(created.body.hangup_url, `${PUBLIC}/api/v2/webhooks/vobiz/hangup`);
    assert.strictEqual(created.body.answer_method, 'POST');
    const att = attachCalls();
    assert.strictEqual(att.length, 1);
    assert.strictEqual(att[0].path, `/api/v1/Account/MA_TEST/numbers/${encodeURIComponent(n.phoneNumber)}/application`);
    assert.strictEqual(att[0].body.application_id, 'app_1');
    assert.strictEqual(att[0].auth, 'MA_TEST', 'main-account credentials');
    assert.ok((await prisma.phoneNumber.findUnique({ where: { id: n.id } })).inboundLinkedAt, 'recorded as linked');
  });

  await test('a second number reuses the same application (no second create)', async () => {
    calls = [];
    const n = await customerNumber();
    assert.strictEqual(await svc.linkVobizNumberForInbound(n.id), true);
    assert.strictEqual(calls.filter((c) => c.path.endsWith('/Application/')).length, 0);
    assert.strictEqual(attachCalls()[0].body.application_id, 'app_1');
  });

  await test('after a restart our existing application is found by name, and its URLs follow PUBLIC_URL', async () => {
    configure({ publicUrl: 'https://api.new-domain.example' });
    const n = await customerNumber();
    assert.strictEqual(await svc.linkVobizNumberForInbound(n.id), true);
    assert.strictEqual(calls.filter((c) => c.method === 'POST' && c.path.endsWith('/Application/')).length, 0, 'not created again');
    assert.strictEqual(apps[0].answer_url, 'https://api.new-domain.example/api/v2/webhooks/vobiz/answer', 'URLs updated');
    assert.strictEqual(attachCalls()[0].body.application_id, 'app_1');
  });

  await test('VOBIZ_APPLICATION_ID, when set, is used as is (no list/create/update)', async () => {
    configure({ appId: 'app_owner_configured' });
    const n = await customerNumber();
    assert.strictEqual(await svc.linkVobizNumberForInbound(n.id), true);
    assert.strictEqual(calls.filter((c) => c.path.includes('/Application/')).length, 0);
    assert.strictEqual(attachCalls()[0].body.application_id, 'app_owner_configured');
  });

  await test('a refused attach never throws, leaves the number unlinked, and the job links it later', async () => {
    configure();
    const n = await customerNumber();
    attachStatus = 404;
    assert.strictEqual(await svc.linkVobizNumberForInbound(n.id), false);
    assert.strictEqual((await prisma.phoneNumber.findUnique({ where: { id: n.id } })).inboundLinkedAt, null);
    attachStatus = 200;
    await svc.linkPendingVobizNumbers(500);
    assert.ok((await prisma.phoneNumber.findUnique({ where: { id: n.id } })).inboundLinkedAt, 'linked by the job');
  });

  await test('the job skips the owner account, other carriers, released numbers and numbers already linked', async () => {
    configure();
    const owner = await customerNumber({ accountType: 'admin' });
    const plivo = await customerNumber({ provider: 'plivo' });
    const released = await customerNumber({ status: 'released' });
    const done = await customerNumber();
    await prisma.phoneNumber.update({ where: { id: done.id }, data: { inboundLinkedAt: new Date() } });
    calls = [];
    await svc.linkPendingVobizNumbers(500);
    const touched = attachCalls().map((c) => decodeURIComponent(c.path.split('/numbers/')[1].split('/')[0]));
    for (const n of [owner, plivo, released, done]) assert.ok(!touched.includes(n.phoneNumber), `${n.phoneNumber} must not be touched`);
  });

  await test('without an https PUBLIC_URL nothing is created or attached', async () => {
    configure({ publicUrl: 'http://localhost:3000' });
    const n = await customerNumber();
    assert.strictEqual(await svc.linkVobizNumberForInbound(n.id), false);
    assert.strictEqual(calls.length, 0);
  });

  await test('simulated mode (no carrier keys) contacts nobody', async () => {
    configure();
    env.VOBIZ_AUTH_ID = '';
    const n = await customerNumber();
    assert.strictEqual(await svc.linkVobizNumberForInbound(n.id), false);
    assert.deepStrictEqual(await svc.linkPendingVobizNumbers(), { checked: 0, linked: 0 });
    assert.strictEqual(calls.length, 0);
  });

  await test('a bought Vobiz number is linked by the purchase flow itself', async () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../src/services/VobizPhoneNumberService.ts'), 'utf8');
    assert.ok(src.indexOf('linkVobizNumberForInbound(newPhone.id)') > src.indexOf('prisma.phoneNumber.create('), 'linked after the number is recorded');
    const boot = require('fs').readFileSync(require('path').join(__dirname, '../src/index.ts'), 'utf8');
    assert.ok(boot.includes('startVobizInboundLinkJob()'), 'retry job started at boot');
  });
}

main()
  .catch((err) => { console.error(err); total++; })
  .finally(async () => {
    global.fetch = realFetch;
    for (const id of users) {
      await prisma.phoneNumber.deleteMany({ where: { userId: id } }).catch(() => {});
      await prisma.user.delete({ where: { id } }).catch(() => {});
    }
    await prisma.$disconnect();
    console.log(`VOBIZ INBOUND LINK: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed`);
    process.exit(passed === total ? 0 : 1);
  });
