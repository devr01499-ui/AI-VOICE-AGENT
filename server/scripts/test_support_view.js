require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Owner "open as customer" support view (owner request 2026-12-12). Production code (SupportViewService,
 * requireAuth, the real admin and support-view route handlers) against the local TEST database.
 * Supabase is a stub that counts calls; nothing real is contacted.
 *  V1 owner only: the permission belongs to the owner role alone, and the service refuses others too
 *  V2 the link: reason required, unknown customer 404, platform admin accounts refused, audited,
 *     only hashes stored
 *  V3 the code works once, within 10 minutes; two tabs opening it at once get one session
 *  V4 the session acts as the customer without touching their sign-in state (no Supabase call, no
 *     last-seen update); a suspended account can still be looked at
 *  V5 money / identity / API-key requests are refused; other changes work and each one is audited;
 *     reads are not logged as changes
 *  V6 Exit ends it; an expired session or a disabled owner ends it at once
 *  V7 normal customer sign-ins are unchanged (still verified with Supabase)
 *  V8 the desktop test-call socket accepts the support token as the customer
 * Run: npm run test:support-view   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const express = require('express');

const { prisma } = require('../dist/lib/prisma');
require('../dist/services/PlatformConfigService').PlatformConfigService.overrideSwitchesForTests({ managedNumbers: true }); // covers the managed-number flow (admin switch, off by default since 2026-12-18)
const svc = require('../dist/services/SupportViewService');
const { supabaseClient } = require('../dist/utils/supabase');
const { requireAuth } = require('../dist/middleware/auth');
const { verifySupabaseToken } = require('../dist/utils/auth');
const { adminRouter } = require('../dist/routes/adminRoutes');
const { supportViewRouter } = require('../dist/routes/supportView');
const { getPermissionsForRole } = require('../dist/admin/permissions');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function adminHandler(method, path) {
  const layer = adminRouter.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
  if (!layer) throw new Error(`route ${method.toUpperCase()} ${path} not found`);
  const handles = layer.route.stack.map((s) => s.handle);
  return handles[handles.length - 1];
}
function callAdmin(fn, { id, body = {}, staff }) {
  return new Promise((resolve) => {
    const res = { statusCode: 200 };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; resolve(res); return res; };
    res.setHeader = () => {};
    const req = { params: { id }, query: {}, body, headers: {}, ip: '127.0.0.1', get: () => 'test-agent', staff };
    Promise.resolve(fn(req, res)).catch((e) => resolve({ statusCode: 'threw', body: String(e && e.stack || e) }));
  });
}

function request(port, method, path, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    if (data) headers['content-length'] = Buffer.byteLength(data);
    const r = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(raw); } catch { /* not json */ } resolve({ status: res.statusCode, json }); });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

const tag = crypto.randomUUID().slice(0, 8);
const OWNER = { id: crypto.randomUUID(), email: `sv-owner-${tag}@claritiy-test.co.in`, name: 'Owner', role: 'owner', status: 'active' };
const ADMIN_STAFF = { id: crypto.randomUUID(), email: `sv-admin-${tag}@claritiy-test.co.in`, name: 'Admin', role: 'admin', status: 'active' };
const customer = { id: crypto.randomUUID(), email: `sv-cust-${tag}@claritiy-test.co.in` };
const other = { id: crypto.randomUUID(), email: `sv-other-${tag}@claritiy-test.co.in` };
const platformAdmin = { id: crypto.randomUUID(), email: `sv-padmin-${tag}@claritiy-test.co.in` };

async function newLink(reason = 'checking agent setup for ticket 42') {
  const res = await callAdmin(adminHandler('post', '/customers/:id/support-link'), { id: customer.id, body: { reason }, staff: OWNER });
  assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body));
  const code = decodeURIComponent(res.body.data.url.split('#sv=')[1]);
  return { res, code };
}

async function main() {
  console.log('\n--- OWNER SUPPORT VIEW (open as customer) ---');
  await prisma.staffUser.create({ data: { id: OWNER.id, email: OWNER.email, name: OWNER.name, role: 'owner', status: 'active' } });
  await prisma.staffUser.create({ data: { id: ADMIN_STAFF.id, email: ADMIN_STAFF.email, name: ADMIN_STAFF.name, role: 'admin', status: 'active' } });
  const lastSeen = new Date('2026-01-01T00:00:00Z');
  await prisma.user.create({ data: { id: customer.id, email: customer.email, passwordHash: 'x', fullName: 'Asha Customer', lastSeenAt: lastSeen } });
  await prisma.user.create({ data: { id: other.id, email: other.email, passwordHash: 'x', fullName: 'Other Customer' } });
  await prisma.user.create({ data: { id: platformAdmin.id, email: platformAdmin.email, passwordHash: 'x', fullName: 'Platform Admin', accountType: 'admin' } });

  let getUserCalls = 0;
  const realGetUser = supabaseClient.auth.getUser;
  supabaseClient.auth.getUser = async () => {
    getUserCalls++;
    return { data: { user: null }, error: Object.assign(new Error('invalid JWT'), { name: 'AuthApiError', status: 403 }) };
  };

  const app = express();
  app.use(express.json());
  app.use('/api/v2/support-view', supportViewRouter);
  const echo = (req, res) => res.json({ success: true, data: { userId: req.userId, workspace: req.effectiveWorkspaceId, support: Boolean(req.supportSession) } });
  app.get('/api/v2/agents', requireAuth, echo);
  app.post('/api/v2/agents', requireAuth, echo);
  app.post('/api/v2/numbers/:id/calling-config', requireAuth, echo);
  app.all('/api/v2/billing/*rest', requireAuth, echo);
  app.all('/api/v2/numbers/*rest', requireAuth, echo);
  app.all('/api/v2/kyc/*rest', requireAuth, echo);
  app.all('/api/v2/team/*rest', requireAuth, echo);
  app.all('/api/v2/apikeys', requireAuth, echo);
  app.all('/api/v2/user/*rest', requireAuth, echo);
  app.all('/api/v2/whatsapp/*rest', requireAuth, echo);
  app.all('/api/v2/calendar/*rest', requireAuth, echo);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const port = server.address().port;

  try {
    await test('V1 only the owner role holds customers:open_dashboard, and the service refuses other staff', async () => {
      for (const role of ['admin', 'sales', 'support', 'finance']) {
        assert.ok(!getPermissionsForRole(role).includes('customers:open_dashboard'), role);
      }
      assert.ok(getPermissionsForRole('owner').includes('customers:open_dashboard'));
      await assert.rejects(() => svc.createSupportLink({ staff: ADMIN_STAFF, customerId: customer.id, reason: 'try it' }), (e) => e.code === 'FORBIDDEN');
    });

    await test('V2 link: reason required, unknown customer 404, platform admin refused, audited, only hashes stored', async () => {
      const h = adminHandler('post', '/customers/:id/support-link');
      assert.strictEqual((await callAdmin(h, { id: customer.id, body: {}, staff: OWNER })).statusCode, 400);
      assert.strictEqual((await callAdmin(h, { id: crypto.randomUUID(), body: { reason: 'look' }, staff: OWNER })).statusCode, 404);
      assert.strictEqual((await callAdmin(h, { id: platformAdmin.id, body: { reason: 'look' }, staff: OWNER })).statusCode, 400);
      // The platform owner's own customer account (recognised by email) is refused too.
      const { ADMIN_EMAIL } = require('../dist/config/constants');
      let ownerAccount = await prisma.user.findFirst({ where: { email: ADMIN_EMAIL } });
      let createdOwnerAccount = false;
      if (!ownerAccount) {
        ownerAccount = await prisma.user.create({ data: { email: ADMIN_EMAIL, passwordHash: 'x', fullName: 'Platform Owner' } });
        createdOwnerAccount = true;
      }
      try {
        assert.strictEqual((await callAdmin(h, { id: ownerAccount.id, body: { reason: 'look' }, staff: OWNER })).statusCode, 400);
      } finally {
        if (createdOwnerAccount) await prisma.user.delete({ where: { id: ownerAccount.id } });
      }
      const { res, code } = await newLink();
      assert.ok(/\/support-view#sv=/.test(res.body.data.url), res.body.data.url);
      assert.strictEqual(res.body.data.linkValidMinutes, 10);
      const audit = await prisma.adminAuditLog.findFirst({ where: { staffId: OWNER.id, action: 'support_view:link_created', customerId: customer.id } });
      assert.ok(audit, 'link creation is audited');
      assert.strictEqual(audit.reason, 'checking agent setup for ticket 42');
      const rows = await prisma.supportSession.findMany({ where: { customerId: customer.id } });
      assert.ok(rows.length >= 1);
      assert.ok(!JSON.stringify(rows).includes(code), 'the code itself is never stored');
    });

    let token;
    await test('V3 the code works once; a second use is refused', async () => {
      const { code } = await newLink();
      const first = await request(port, 'POST', '/api/v2/support-view/exchange', { body: { code } });
      assert.strictEqual(first.status, 200, JSON.stringify(first.json));
      token = first.json.data.token;
      assert.ok(token.startsWith('sv_'));
      assert.strictEqual(first.json.data.customer.id, customer.id);
      const again = await request(port, 'POST', '/api/v2/support-view/exchange', { body: { code } });
      assert.strictEqual(again.status, 401);
      assert.strictEqual(again.json.error, 'LINK_INVALID');
      assert.ok(await prisma.adminAuditLog.findFirst({ where: { staffId: OWNER.id, action: 'support_view:open', customerId: customer.id } }), 'opening is audited');
      const row = await prisma.supportSession.findFirst({ where: { customerId: customer.id, linkUsedAt: { not: null } } });
      assert.ok(!JSON.stringify(row).includes(token), 'the session token itself is never stored');
    });

    await test('V3 two tabs opening the same link at once get exactly one session; an expired link is refused', async () => {
      const { code } = await newLink();
      const both = await Promise.all([1, 2, 3].map(() => request(port, 'POST', '/api/v2/support-view/exchange', { body: { code } })));
      assert.strictEqual(both.filter((r) => r.status === 200).length, 1, JSON.stringify(both.map((r) => r.status)));
      const { code: late } = await newLink();
      await prisma.supportSession.updateMany({ where: { customerId: customer.id, linkUsedAt: null }, data: { linkExpiresAt: new Date(Date.now() - 1000) } });
      assert.strictEqual((await request(port, 'POST', '/api/v2/support-view/exchange', { body: { code: late } })).status, 401);
      assert.strictEqual((await request(port, 'POST', '/api/v2/support-view/exchange', { body: { code: 'short' } })).status, 401);
    });

    await test('V4 the session acts as the customer: no Supabase call, last-seen untouched, suspended account still viewable', async () => {
      const before = getUserCalls;
      const r = await request(port, 'GET', '/api/v2/agents', { token });
      assert.strictEqual(r.status, 200, JSON.stringify(r.json));
      assert.deepStrictEqual(r.json.data, { userId: customer.id, workspace: customer.id, support: true });
      assert.strictEqual(getUserCalls, before, 'the support token never reaches Supabase');
      await wait(100);
      const row = await prisma.user.findUnique({ where: { id: customer.id } });
      assert.strictEqual(row.lastSeenAt.toISOString(), lastSeen.toISOString(), 'the customer last-seen time is not changed');
      await prisma.user.update({ where: { id: customer.id }, data: { accountStatus: 'suspended', suspendedReason: 'test' } });
      try {
        assert.strictEqual((await request(port, 'GET', '/api/v2/agents', { token })).status, 200);
      } finally {
        await prisma.user.update({ where: { id: customer.id }, data: { accountStatus: 'active', suspendedReason: null } });
      }
    });

    await test('V5 money, identity and API-key requests are refused with SUPPORT_VIEW_BLOCKED', async () => {
      const blocked = [
        ['POST', '/api/v2/billing/create-plan-order'],
        ['POST', '/api/v2/billing/verify-plan'],
        ['POST', '/api/v2/billing/gstin'],
        ['POST', '/api/v2/numbers/create-order'],
        ['POST', '/api/v2/numbers/purchase'],
        ['POST', '/api/v2/numbers/claim'],
        ['POST', '/api/v2/numbers/plivo/onboard'],
        ['POST', '/api/v2/numbers/abc/mark-funded-and-activate'],
        ['PATCH', '/api/v2/numbers/abc/activate'],
        ['DELETE', '/api/v2/numbers/abc'],
        ['POST', '/api/v2/kyc/verify-document'],
        ['POST', '/api/v2/kyc/start'],
        ['POST', '/api/v2/team/invite'],
        ['DELETE', '/api/v2/team/m1'],
        ['GET', '/api/v2/apikeys'],
        ['POST', '/api/v2/apikeys'],
        ['POST', '/api/v2/user/billing-config'],
        ['POST', '/api/v2/user/verify-gemini-key'],
        ['POST', '/api/v2/user/ip-allowlist'],
        ['POST', '/api/v2/whatsapp/account'],
        ['DELETE', '/api/v2/whatsapp/account'],
        ['POST', '/api/v2/calendar/connect-url'],
        ['POST', '/api/v2/billing/create-plan-order?x=1'],
        ['POST', '/api/v2/numbers/purchase/'],
      ];
      for (const [method, path] of blocked) {
        const r = await request(port, method, path, { token, body: {} });
        assert.strictEqual(r.status, 403, `${method} ${path} -> ${r.status}`);
        assert.strictEqual(r.json.error, 'SUPPORT_VIEW_BLOCKED', `${method} ${path}`);
      }
      // Reads of billing and numbers stay open (the owner can look at everything except saved keys).
      assert.strictEqual((await request(port, 'GET', '/api/v2/billing/minutes-overview', { token })).status, 200);
      assert.strictEqual((await request(port, 'GET', '/api/v2/numbers/mine', { token })).status, 200);
    });

    await test('V5 other changes work and each one is audited under the owner; reads are not logged as changes', async () => {
      const count = () => prisma.adminAuditLog.count({ where: { staffId: OWNER.id, action: 'support_view:change', customerId: customer.id } });
      const start = await count();
      assert.strictEqual((await request(port, 'GET', '/api/v2/agents', { token })).status, 200);
      await wait(150);
      assert.strictEqual(await count(), start, 'a read is not a change');
      assert.strictEqual((await request(port, 'POST', '/api/v2/agents', { token, body: { name: 'New agent' } })).status, 200);
      assert.strictEqual((await request(port, 'POST', '/api/v2/numbers/abc/calling-config', { token, body: {} })).status, 200);
      await wait(200);
      assert.strictEqual(await count(), start + 2);
      const last = await prisma.adminAuditLog.findFirst({ where: { staffId: OWNER.id, action: 'support_view:change', customerId: customer.id }, orderBy: { createdAt: 'desc' } });
      assert.strictEqual(last.after.method, 'POST');
      assert.ok(['/api/v2/agents', '/api/v2/numbers/abc/calling-config'].includes(last.after.path), last.after.path);
      assert.strictEqual(last.after.status, 200);
      assert.ok(!JSON.stringify(last.after).includes('New agent'), 'request bodies are not copied into the log');
    });

    await test('V8 the desktop test-call socket accepts the support token as the customer', async () => {
      const v = await verifySupabaseToken(token);
      assert.ok(v && v.sub === customer.id && v.supportSession && v.supportSession.staffId === OWNER.id);
      assert.strictEqual(await verifySupabaseToken('sv_not-a-real-token-at-all-000000000000'), null);
    });

    await test('V6 Exit ends the session; the next request gets SUPPORT_SESSION_ENDED', async () => {
      const end = await request(port, 'POST', '/api/v2/support-view/end', { token });
      assert.strictEqual(end.status, 200);
      const r = await request(port, 'GET', '/api/v2/agents', { token });
      assert.strictEqual(r.status, 401);
      assert.strictEqual(r.json.error, 'SUPPORT_SESSION_ENDED');
      assert.ok(await prisma.adminAuditLog.findFirst({ where: { staffId: OWNER.id, action: 'support_view:end', customerId: customer.id } }), 'ending is audited');
      assert.strictEqual(await verifySupabaseToken(token), null);
    });

    await test('V6 an expired session, or an owner account that is disabled, ends the session at once', async () => {
      const { code } = await newLink();
      const t1 = (await request(port, 'POST', '/api/v2/support-view/exchange', { body: { code } })).json.data.token;
      assert.strictEqual((await request(port, 'GET', '/api/v2/agents', { token: t1 })).status, 200);
      await prisma.staffUser.update({ where: { id: OWNER.id }, data: { status: 'disabled' } });
      try {
        assert.strictEqual((await request(port, 'GET', '/api/v2/agents', { token: t1 })).status, 401, 'disabled owner');
      } finally {
        await prisma.staffUser.update({ where: { id: OWNER.id }, data: { status: 'active' } });
      }
      assert.strictEqual((await request(port, 'GET', '/api/v2/agents', { token: t1 })).status, 200);
      await prisma.supportSession.updateMany({ where: { customerId: customer.id, revokedAt: null, expiresAt: { not: null } }, data: { expiresAt: new Date(Date.now() - 1000) } });
      assert.strictEqual((await request(port, 'GET', '/api/v2/agents', { token: t1 })).status, 401, 'expired');
    });

    await test('V7 normal sign-in tokens still go to Supabase exactly as before', async () => {
      const before = getUserCalls;
      const r = await request(port, 'GET', '/api/v2/agents', { token: 'eyJhbGciOi.not-a-real.jwt' });
      assert.strictEqual(r.status, 401);
      assert.strictEqual(r.json.error, 'Unauthorized: Invalid Supabase signature token');
      assert.strictEqual(getUserCalls, before + 1);
    });
  } finally {
    supabaseClient.auth.getUser = realGetUser;
    await new Promise((r) => server.close(r));
  }
}

main()
  .catch((err) => { console.error(err); total++; })
  .finally(async () => {
    const ids = [customer.id, other.id, platformAdmin.id];
    await prisma.supportSession.deleteMany({ where: { customerId: { in: ids } } }).catch(() => {});
    await prisma.adminAuditLog.deleteMany({ where: { staffId: { in: [OWNER.id, ADMIN_STAFF.id] } } }).catch(() => {});
    await prisma.staffUser.deleteMany({ where: { id: { in: [OWNER.id, ADMIN_STAFF.id] } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
    svc.resetSupportViewForTests();
    await prisma.$disconnect();
    console.log(`SUPPORT VIEW: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed`);
    process.exit(passed === total ? 0 : 1);
  });
