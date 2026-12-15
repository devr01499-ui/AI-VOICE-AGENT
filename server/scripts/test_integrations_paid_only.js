require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Integrations are a paid-plan feature (owner decision 2026-12-15): API keys (create AND use), agent
 * and account webhooks (n8n, Zapier, Make, any URL) and MCP servers work only while the account has
 * an active paid plan (hasActivePaidPlan: a bought plan, not past its 30-day validity, not suspended).
 * Leftover free minutes do not count.
 *
 * Production routers behind the real requireAuth / requireAuthOrApiKey (Supabase stubbed); outbound
 * webhook HTTP stubbed by replacing global fetch. The MCP call sites are checked at source level
 * (a real call needs the voice AI service), plus the shared ownerHasActivePaidPlan check itself.
 * Run: npm run test:integrations-paid   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { prisma } = require('../dist/lib/prisma');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}

const DAY = 86400000;

async function main() {
  console.log('\n--- INTEGRATIONS: PAID PLANS ONLY ---');
  const { supabaseClient } = require('../dist/utils/supabase');
  const { requireAuth } = require('../dist/middleware/auth');
  const { requireAuthOrApiKey } = require('../dist/middleware/authWrapper');
  const { ownerHasActivePaidPlan, clearPaidPlanCacheForTests } = require('../dist/middleware/planValidation');
  const { WebhookDispatcher, clearWebhookCacheForTests } = require('../dist/utils/WebhookDispatcher');
  const { EncryptionService } = require('../dist/utils/EncryptionService');

  const emails = new Map();
  supabaseClient.auth.getUser = async (token) => {
    if (!emails.has(token)) return { data: { user: null }, error: { message: 'invalid' } };
    const now = new Date().toISOString();
    return { data: { user: { id: token, email: emails.get(token), email_confirmed_at: now, user_metadata: { email_confirmed_at: now } } }, error: null };
  };
  const newUser = async (accountType, extra = {}) => {
    const id = crypto.randomUUID();
    const email = `ip-${id.slice(0, 8)}@claritiy-test.co.in`;
    emails.set(id, email);
    // Every account has minutes left, so only the PLAN decides (free minutes must not unlock integrations).
    await prisma.user.create({ data: { id, email, fullName: 'Integrations Test', passwordHash: 'x', accountType, callingBalanceMinutes: 100, minutesRemainingSeconds: 6000, ...extra } });
    return id;
  };

  const app = express();
  app.use(express.json());
  app.use('/api/v2/apikeys', require('../dist/routes/apikeys').default);
  app.use('/api/v2/agents', require('../dist/routes/agents').default);
  app.use('/api/v2/calls', requireAuthOrApiKey, require('../dist/routes/calls').default);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const realFetch = globalThis.fetch;
  const call = (method, url, token, body) => realFetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined })
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

  const paid = await newUser('developer', { planExpiresAt: new Date(Date.now() + 20 * DAY) });
  const legacyPaid = await newUser('professional'); // bought before plans had an end date
  const free = await newUser('free');
  const expired = await newUser('developer', { planExpiresAt: new Date(Date.now() - DAY) });
  const suspended = await newUser('developer', { planExpiresAt: new Date(Date.now() + 20 * DAY), accountStatus: 'suspended' });

  try {
    await test('API keys: a paid plan can create one; free minutes, an expired plan or a suspended account cannot', async () => {
      const ok = await call('POST', '/api/v2/apikeys', paid, { name: 'n8n' });
      assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
      assert.ok(String(ok.body.data.key).startsWith('claritiy_live_'));
      for (const who of [free, expired]) {
        const r = await call('POST', '/api/v2/apikeys', who, { name: 'x' });
        assert.strictEqual(r.status, 403, JSON.stringify(r.body));
        assert.strictEqual(r.body.code, 'PAID_PLAN_REQUIRED');
      }
      assert.strictEqual((await call('POST', '/api/v2/apikeys', suspended, { name: 'x' })).status, 403);
      assert.strictEqual(await prisma.apiKey.count({ where: { userId: { in: [free, expired, suspended] } } }), 0, 'no key was stored');
    });

    await test('API keys: a key works on a paid plan and stops (403 PAID_PLAN_REQUIRED) when the plan lapses, then works again', async () => {
      const made = await call('POST', '/api/v2/apikeys', paid, { name: 'zapier' });
      const key = made.body.data.key;
      const ok = await call('GET', '/api/v2/calls', key);
      assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));

      await prisma.user.update({ where: { id: paid }, data: { planExpiresAt: new Date(Date.now() - 1000) } });
      const lapsed = await call('GET', '/api/v2/calls', key);
      assert.strictEqual(lapsed.status, 403, JSON.stringify(lapsed.body));
      assert.strictEqual(lapsed.body.code, 'PAID_PLAN_REQUIRED');
      const start = await call('POST', '/api/v2/calls', key, { agentId: crypto.randomUUID(), phoneNumber: '+919876543210' });
      assert.strictEqual(start.status, 403, 'cannot start calls either');

      await prisma.user.update({ where: { id: paid }, data: { accountType: 'free', planExpiresAt: null } });
      assert.strictEqual((await call('GET', '/api/v2/calls', key)).status, 403, 'downgraded to free');

      await prisma.user.update({ where: { id: paid }, data: { accountType: 'developer', planExpiresAt: new Date(Date.now() + 20 * DAY) } });
      assert.strictEqual((await call('GET', '/api/v2/calls', key)).status, 200, 'works again after a new purchase');
    });

    await test('API keys: listing and revoking stay possible without a paid plan', async () => {
      const row = await prisma.apiKey.create({ data: { userId: expired, keyHash: crypto.randomBytes(32).toString('hex'), keyPrefix: 'claritiy_live_', name: 'old' } });
      const list = await call('GET', '/api/v2/apikeys', expired);
      assert.strictEqual(list.status, 200);
      assert.ok(list.body.data.some((k) => k.id === row.id));
      assert.strictEqual((await call('DELETE', `/api/v2/apikeys/${row.id}`, expired)).status, 200);
    });

    await test('profile tells the dashboard (server-decided hasPaidPlan)', async () => {
      const p1 = await call('GET', '/api/v2/agents/me/profile', paid);
      assert.strictEqual(p1.status, 200, JSON.stringify(p1.body));
      assert.strictEqual(p1.body.data.hasPaidPlan, true);
      assert.strictEqual((await call('GET', '/api/v2/agents/me/profile', legacyPaid)).body.data.hasPaidPlan, true);
      assert.strictEqual((await call('GET', '/api/v2/agents/me/profile', free)).body.data.hasPaidPlan, false);
      assert.strictEqual((await call('GET', '/api/v2/agents/me/profile', expired)).body.data.hasPaidPlan, false);
    });

    // ── Webhooks ──────────────────────────────────────────────────────────────
    const hookCfg = (secret) => JSON.stringify({ webhooks: { url: 'https://93.184.216.34/hook', events: ['call_ended'], secret: EncryptionService.encrypt(secret) } });
    const paidAgent = await prisma.agent.create({ data: { userId: legacyPaid, name: 'Paid hooks', agentConfig: hookCfg('p') } });
    const freeAgent = await prisma.agent.create({ data: { userId: free, name: 'Free hooks', agentConfig: hookCfg('f') } });
    const expiredAgent = await prisma.agent.create({ data: { userId: expired, name: 'Expired hooks', agentConfig: hookCfg('e') } });
    await prisma.webhook.create({ data: { userId: free, eventType: '*', url: 'https://93.184.216.34/account-hook', secretKey: EncryptionService.encrypt('a') } });
    await prisma.webhook.create({ data: { userId: legacyPaid, eventType: '*', url: 'https://93.184.216.34/account-hook', secretKey: EncryptionService.encrypt('a') } });

    const sent = async (params) => {
      const urls = [];
      clearWebhookCacheForTests();
      globalThis.fetch = async (url) => { urls.push(String(url)); return new Response('ok', { status: 200 }); };
      try { await WebhookDispatcher.dispatch(params); } finally { globalThis.fetch = realFetch; }
      return urls;
    };

    await test('webhooks: delivered for a paid account (agent + account webhooks)', async () => {
      const urls = await sent({ agentId: paidAgent.id, userId: legacyPaid, eventType: 'call_ended', payload: { callId: 'c1' } });
      assert.deepStrictEqual(urls.sort(), ['https://93.184.216.34/account-hook', 'https://93.184.216.34/hook']);
    });

    await test('webhooks: nothing is sent for a free or expired account', async () => {
      assert.deepStrictEqual(await sent({ agentId: freeAgent.id, userId: free, eventType: 'call_ended', payload: { callId: 'c2' } }), []);
      assert.deepStrictEqual(await sent({ agentId: expiredAgent.id, userId: expired, eventType: 'call_ended', payload: { callId: 'c3' } }), []);
      assert.deepStrictEqual(await sent({ userId: free, eventType: 'call_ended', payload: { callId: 'c4' } }), [], 'account webhook');
    });

    await test('webhooks: with only the agent known, the agent owner\'s plan decides', async () => {
      assert.deepStrictEqual(await sent({ agentId: paidAgent.id, eventType: 'call_ended', payload: { callId: 'c5' } }), ['https://93.184.216.34/hook']);
      assert.deepStrictEqual(await sent({ agentId: freeAgent.id, eventType: 'call_ended', payload: { callId: 'c6' } }), []);
    });

    await test('webhooks: call_analyzed carries the saved call transcript (the website promises it)', async () => {
      const { AnalysisService } = require('../dist/services/AnalysisService');
      const callRow = await prisma.call.create({ data: { userId: legacyPaid, agentId: paidAgent.id, recipientPhoneNumber: '+919811100077', status: 'completed', durationSeconds: 40 } });
      await prisma.transcriptSegment.createMany({ data: [
        { callId: callRow.id, speaker: 'agent', content: 'Namaste, Lotus Dental here.', startTime: 0, endTime: 2, sequenceNumber: 1 },
        { callId: callRow.id, speaker: 'user', content: 'I want a Saturday slot.', startTime: 3, endTime: 5, sequenceNumber: 2 },
      ] });
      await prisma.agent.update({ where: { id: paidAgent.id }, data: { agentConfig: JSON.stringify({ webhooks: { url: 'https://93.184.216.34/hook', events: ['call_analyzed'] } }) } });
      const bodies = [];
      clearWebhookCacheForTests();
      globalThis.fetch = async (url, init) => { if (String(url).endsWith('/hook')) bodies.push(JSON.parse(init.body)); return new Response('ok', { status: 200 }); };
      try {
        await AnalysisService.persistResult(callRow, { version: '1.0.0', labels: [] }, { status: 'completed', resultLabel: 'Booked', score: null, confidence: 0.9, summary: 'Booked Saturday.', sentiment: 'Positive', fields: {}, evidence: {} });
        for (let i = 0; i < 50 && bodies.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
      } finally { globalThis.fetch = realFetch; }
      assert.strictEqual(bodies.length, 1, 'one call_analyzed delivery');
      assert.strictEqual(bodies[0].event, 'call_analyzed');
      assert.strictEqual(bodies[0].data.transcript, 'Agent: Namaste, Lotus Dental here.\nCaller: I want a Saturday slot.');
      assert.strictEqual(bodies[0].data.summary, 'Booked Saturday.');
    });

    await test('alert webhooks follow the same rule: sent for a paid account, not for a free one', async () => {
      const { AlertEvaluator } = require('../dist/services/AlertEvaluator');
      const rule = (userId, tag) => prisma.alertRule.create({ data: { userId, name: `always ${tag}`, metric: 'call_volume', comparator: 'greater_than', thresholdValue: -1, notificationWebhookUrl: `https://93.184.216.34/alert-${tag}` } });
      await rule(legacyPaid, 'paid');
      await rule(free, 'free');
      const urls = [];
      clearWebhookCacheForTests();
      globalThis.fetch = async (url) => { urls.push(String(url)); return new Response('ok', { status: 200 }); };
      try {
        await AlertEvaluator.evaluateAllRules(legacyPaid);
        await AlertEvaluator.evaluateAllRules(free);
        for (let i = 0; i < 50 && urls.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
        await new Promise((r) => setTimeout(r, 100));
      } finally { globalThis.fetch = realFetch; }
      assert.deepStrictEqual(urls, ['https://93.184.216.34/alert-paid']);
      assert.strictEqual(await prisma.alertIncident.count({ where: { userId: free } }), 1, 'the free account still gets the incident (and email)');
    });

    // ── MCP ───────────────────────────────────────────────────────────────────
    await test('MCP: ownerHasActivePaidPlan is true only for an active paid plan (unknown account fails closed)', async () => {
      clearPaidPlanCacheForTests();
      assert.strictEqual(await ownerHasActivePaidPlan(legacyPaid), true);
      assert.strictEqual(await ownerHasActivePaidPlan(free), false);
      assert.strictEqual(await ownerHasActivePaidPlan(expired), false);
      assert.strictEqual(await ownerHasActivePaidPlan(suspended), false);
      assert.strictEqual(await ownerHasActivePaidPlan(crypto.randomUUID()), false);
      assert.strictEqual(await ownerHasActivePaidPlan(''), false);
    });

    await test('MCP: live calls and browser test calls connect MCP servers only for a paid account', async () => {
      const orch = fs.readFileSync(path.join(__dirname, '../src/core/orchestrator/CallOrchestrator.ts'), 'utf-8').replace(/\r\n/g, '\n');
      assert.ok(/const mcpAllowed = hasMcpServers && \(await ownerHasActivePaidPlan\(String\(agent\.userId/.test(orch), 'live call checks the agent owner');
      assert.ok(/if \(mcpAllowed\) \{\s*try \{\s*const discovery = await Promise\.race\(\[\s*McpService\.fetchMcpTools/.test(orch), 'discovery runs only when allowed');
      const sandbox = fs.readFileSync(path.join(__dirname, '../src/websockets/SandboxStreamHandler.ts'), 'utf-8').replace(/\r\n/g, '\n');
      assert.ok(sandbox.includes('parsedCfg.mcpServers.length > 0 && (await ownerHasActivePaidPlan(agent.userId).catch(() => false))) {\n            const mcpDiscovery = await McpService.fetchMcpTools'), 'test calls check the agent owner');
    });
  } finally {
    globalThis.fetch = realFetch;
    server.close();
  }

  console.log(`\nIntegrations paid-only: ${passed}/${total} passed`);
  await prisma.$disconnect().catch(() => {});
  process.exit(passed === total ? 0 : 1);
}

main().catch(async (err) => { console.error(err); await prisma.$disconnect().catch(() => {}); process.exit(1); });
