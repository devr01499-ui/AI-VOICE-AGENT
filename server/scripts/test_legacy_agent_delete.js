require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Old test agents can be deleted (owner report 2026-12-06: "We could not open 'Latency Test Agent'.
 * Request validation failed" / "Dummy Agent"). Early scripts, run against the live database before
 * the test-database guard, created agents with non-UUID ids ('latency-test-agent',
 * 'dummy-agent-id-1234') in the owner's account. Every agent route refused those ids, so they could be
 * neither opened nor deleted. DELETE now accepts them, still only for the caller's own agents.
 * Production route chain (validation, limiter, handler) against the local TEST database.
 * Run: npm run test:legacy-agent-delete   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const agentsRouter = require('../dist/routes/agents').default;
const { prisma } = require('../dist/lib/prisma');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}

/** The route's middleware chain after requireAuth (validation, limiter) and its handler. */
function route(method, path) {
  const layer = agentsRouter.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
  if (!layer) throw new Error(`route ${method} ${path} missing`);
  const handles = layer.route.stack.map((s) => s.handle);
  return (req) => new Promise((resolve) => {
    const res = { statusCode: 200, headers: {} };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; resolve(res); return res; };
    res.setHeader = (k, v) => { res.headers[k] = v; };
    res.getHeader = (k) => res.headers[k];
    res.set = res.setHeader;
    res.send = (b) => { res.body = b; resolve(res); return res; };
    res.end = () => resolve(res);
    let i = 1; // skip requireAuth: the test supplies the signed-in user
    const next = (err) => {
      if (err) return resolve({ statusCode: err.statusCode || 'next-error', body: String(err.message || err) });
      const h = handles[i++];
      if (!h) return resolve(res);
      // Express turns a thrown error (validation throws synchronously) into its status code.
      const fail = (e) => resolve({ statusCode: (e && e.statusCode) || 'threw', body: String((e && e.message) || e) });
      try { Promise.resolve(h(req, res, next)).catch(fail); } catch (e) { fail(e); }
    };
    next();
  });
}
const reqFor = (userId, agentId) => ({ userId, effectiveWorkspaceId: userId, user: { id: userId }, workspaceRole: 'admin', params: { agentId }, body: {}, headers: {}, query: {}, ip: `10.8.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, app: { get: () => false } });

const users = [];
const suffix = crypto.randomBytes(4).toString('hex');
async function main() {
  console.log('\n--- OLD TEST AGENTS CAN BE DELETED ---');
  const owner = crypto.randomUUID();
  const other = crypto.randomUUID();
  for (const id of [owner, other]) {
    users.push(id);
    await prisma.user.create({ data: { id, email: `la-${id.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Legacy Agent', passwordHash: 'x', accountType: 'professional' } });
  }
  const del = route('delete', '/:agentId');
  const get = route('get', '/:agentId');
  const latencyId = `latency-test-agent-${suffix}`;
  const dummyId = `dummy-agent-id-${suffix}`;
  await prisma.agent.create({ data: { id: latencyId, userId: owner, name: 'Latency Test Agent', systemPrompt: 'x' } });
  await prisma.agent.create({ data: { id: dummyId, userId: owner, name: 'Dummy Agent', systemPrompt: 'x' } });

  await test('opening an old test agent is still refused (it has no valid id)', async () => {
    const r = await get(reqFor(owner, latencyId));
    assert.strictEqual(r.statusCode, 400, JSON.stringify(r.body));
  });

  await test('the owner deletes both old test agents (archived, gone from lists)', async () => {
    for (const id of [latencyId, dummyId]) {
      const r = await del(reqFor(owner, id));
      assert.strictEqual(r.statusCode, 200, `${id}: ${JSON.stringify(r.body)}`);
      assert.strictEqual((await prisma.agent.findUnique({ where: { id } })).status, 'archived');
    }
  });

  await test('another account cannot delete someone else\'s old test agent', async () => {
    const id = `legacy-other-${suffix}`;
    await prisma.agent.create({ data: { id, userId: owner, name: 'Owner Legacy', systemPrompt: 'x' } });
    const r = await del(reqFor(other, id));
    assert.strictEqual(r.statusCode, 404);
    assert.notStrictEqual((await prisma.agent.findUnique({ where: { id } })).status, 'archived');
  });

  await test('ids with other characters are still refused before any database work', async () => {
    for (const bad of ['../etc', 'a b', `x'; DROP`, 'x'.repeat(65)]) {
      const r = await del(reqFor(owner, bad));
      assert.strictEqual(r.statusCode, 400, `${bad}: ${r.statusCode}`);
    }
  });

  await test('normal agents (UUID ids) are deleted as before', async () => {
    const a = await prisma.agent.create({ data: { userId: owner, name: 'Normal', systemPrompt: 'x' } });
    const r = await del(reqFor(owner, a.id));
    assert.strictEqual(r.statusCode, 200);
    assert.strictEqual((await prisma.agent.findUnique({ where: { id: a.id } })).status, 'archived');
  });
}

main()
  .catch((err) => { console.error(err); total++; })
  .finally(async () => {
    for (const id of users) {
      await prisma.auditLog?.deleteMany?.({ where: { workspaceOwnerId: id } }).catch(() => {});
      await prisma.agent.deleteMany({ where: { userId: id } }).catch(() => {});
      await prisma.user.delete({ where: { id } }).catch(() => {});
    }
    await prisma.$disconnect();
    console.log(`OLD TEST AGENTS: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed`);
    process.exit(passed === total ? 0 : 1);
  });
