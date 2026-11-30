require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Gemini usage metering (feat/gemini-usage-metering): every Gemini request is recorded per account and
 * per feature, and the admin console reports it. Runs the production code with the network stubbed.
 *
 *  G1  text requests record Google's token counts against the account and feature (customer key = "customer")
 *  G2  a reply without usage counts is recorded as an estimate; platform features record no account
 *  G3  voice sessions: the last count of each turn is used, turns are summed, recorded once at the end
 *  G4  embeddings: one record per indexing batch (characters / 4), cache hits cost nothing
 *  G5  reports: totals, per feature, per model, per day in IST, accounts ranked, costs only for our key
 *  G6  price list: validated, saved with an audit entry, an unpriced model gives no cost (never a guess)
 *  G7  admin routes: right permissions, input limits, chatbot section
 *  G8  metering never throws and never blocks: a database failure keeps the records for the next try
 */
const assert = require('assert');
const crypto = require('crypto');
const { prisma } = require('../dist/lib/prisma');

let passed = 0;
let total = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}
function call(fn, { params = {}, query = {}, body = {}, staff } = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200 };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; resolve(res); return res; };
    const req = { params, query, body, headers: {}, ip: '127.0.0.1', get: () => 'test-agent', staff };
    Promise.resolve(fn(req, res, () => resolve({ statusCode: 'next' }))).catch((e) => resolve({ statusCode: 'threw', body: String(e) }));
  });
}
const OWNER = { id: `owner-${crypto.randomUUID().slice(0, 8)}`, email: 'owner@claritiy-test.co.in', name: 'Owner', role: 'owner', status: 'active' };

const users = [];
async function newUser(extra = {}) {
  const id = crypto.randomUUID();
  users.push(id);
  await prisma.user.create({ data: { id, email: `usage-${id.slice(0, 8)}@claritiy-test.co.in`, fullName: `Usage ${id.slice(0, 4)}`, passwordHash: 'x', accountType: 'professional', ...extra } });
  return id;
}

async function main() {
  console.log('\n--- GEMINI USAGE METERING ---');
  const { GeminiUsageMeter, LiveUsageTally, tokensFromGoogleUsage } = require('../dist/services/usage/GeminiUsageMeter');
  const textModel = require('../dist/services/ai/textModel');
  const report = require('../dist/services/usage/GeminiUsageReport');
  const savedKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-platform-key';

  await test('G1 text requests record Google token counts against the account and feature', async () => {
    const id = await newUser();
    const byok = await newUser({ geminiApiKey: 'AIza-customer-own-key' });
    const seenKeys = [];
    textModel.setTextModelTransportForTests({
      async generate(req) {
        seenKeys.push(req.apiKey);
        return { text: 'ok', usage: { promptTokenCount: 120, candidatesTokenCount: 30, thoughtsTokenCount: 5, totalTokenCount: 155 } };
      },
    });
    try {
      await textModel.generateText({ workspaceId: id, systemInstruction: 's', prompt: 'p', purpose: 'prompt-coach' });
      await textModel.generateText({ workspaceId: byok, systemInstruction: 's', prompt: 'p', purpose: 'test-lab-agent', usageRefId: 'run-1' });
    } finally {
      textModel.setTextModelTransportForTests(null);
    }
    await GeminiUsageMeter.flush();
    const a = await prisma.geminiUsageEvent.findFirst({ where: { userId: id } });
    assert.ok(a, 'record written');
    assert.strictEqual(a.source, 'prompt_coach');
    assert.strictEqual(a.inputTokens, 120);
    assert.strictEqual(a.outputTokens, 35, 'thinking tokens are billed as output');
    assert.strictEqual(a.totalTokens, 155);
    assert.strictEqual(a.keyOwner, 'platform');
    assert.strictEqual(a.estimated, false);
    const b = await prisma.geminiUsageEvent.findFirst({ where: { userId: byok } });
    assert.strictEqual(b.source, 'test_lab');
    assert.strictEqual(b.keyOwner, 'customer', "the customer's own key is not our cost");
    assert.strictEqual(b.refId, 'run-1');
    assert.deepStrictEqual(seenKeys, ['test-platform-key', 'AIza-customer-own-key']);
  });

  await test('G2 no usage counts = estimate; platform features (chatbot) record no account', async () => {
    const id = await newUser();
    textModel.setTextModelTransportForTests({ async generate() { return 'x'.repeat(400); } });
    try {
      await textModel.generateText({ workspaceId: id, systemInstruction: 'a'.repeat(200), prompt: 'b'.repeat(200), purpose: 'agent-builder' });
      await textModel.generateText({ workspaceId: '', platformApiKey: 'chatbot-key', systemInstruction: 's', prompt: 'p', purpose: 'website-chat', usageSource: 'website_chat_text', usageRefId: 'conv-1' });
      await assert.rejects(
        textModel.generateText({ workspaceId: '', platformApiKey: '', systemInstruction: 's', prompt: 'p', purpose: 'website-chat' }),
        (e) => e.kind === 'not_configured',
        'an empty platform key never falls back to a customer key'
      );
    } finally {
      textModel.setTextModelTransportForTests(null);
    }
    await GeminiUsageMeter.flush();
    const est = await prisma.geminiUsageEvent.findFirst({ where: { userId: id } });
    assert.strictEqual(est.estimated, true);
    assert.strictEqual(est.source, 'agent_builder');
    assert.strictEqual(est.inputTokens, 100);
    assert.strictEqual(est.outputTokens, 100);
    const bot = await prisma.geminiUsageEvent.findFirst({ where: { refId: 'conv-1' } });
    assert.strictEqual(bot.userId, null);
    assert.strictEqual(bot.source, 'website_chat_text');
    assert.strictEqual(bot.keyOwner, 'platform');
  });

  await test('G3 voice: last count of each turn, turns summed, recorded once when the session ends', async () => {
    const tally = new LiveUsageTally();
    tally.observe({ promptTokenCount: 100, responseTokenCount: 10, responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 10 }] });
    tally.observe({ promptTokenCount: 100, responseTokenCount: 40, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 60 }, { modality: 'TEXT', tokenCount: 40 }], responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 40 }] });
    tally.endTurn();
    tally.observe({ promptTokenCount: 250, responseTokenCount: 50 });
    const t = tally.drain();
    assert.deepStrictEqual(t, { inputTokens: 350, outputTokens: 90, audioInputTokens: 60, audioOutputTokens: 40, turns: 2 });
    assert.strictEqual(tally.drain().inputTokens, 0, 'drain empties the tally');

    // Real provider: a session ending through closeSession records exactly one row.
    const { GeminiLiveProvider } = require('../dist/providers/gemini/GeminiLiveProvider');
    const provider = new GeminiLiveProvider();
    const id = await newUser();
    const live = new LiveUsageTally();
    const callId = `call-${crypto.randomUUID()}`;
    provider.activeSessions.set('s1', {
      ws: { readyState: 3, close() {} }, callbacks: {}, createdAt: Date.now(), userId: id, callId,
      targetModel: 'models/gemini-3.8-live', apiKey: 'customer-own', usage: live,
    });
    provider.handleServerEvent('s1', { usageMetadata: { promptTokenCount: 80, responseTokenCount: 20 } });
    provider.handleServerEvent('s1', { serverContent: { turnComplete: true } });
    provider.handleServerEvent('s1', { usageMetadata: { promptTokenCount: 150, responseTokenCount: 30 } });
    await provider.closeSession('s1');
    await provider.closeSession('s1');
    await GeminiUsageMeter.flush();
    const rows = await prisma.geminiUsageEvent.findMany({ where: { refId: callId } });
    assert.strictEqual(rows.length, 1, 'one record per session');
    assert.strictEqual(rows[0].inputTokens, 230);
    assert.strictEqual(rows[0].outputTokens, 50);
    assert.strictEqual(rows[0].requests, 2, 'turns');
    assert.strictEqual(rows[0].source, 'voice_call');
    assert.strictEqual(rows[0].keyOwner, 'customer');
    assert.strictEqual(rows[0].userId, id);
  });

  await test('G4 embeddings: one record per indexing batch, cache hits cost nothing', async () => {
    const emb = require('../dist/utils/embedding');
    emb.clearEmbeddingCache();
    const id = await newUser();
    const origFetch = global.fetch;
    let calls = 0;
    global.fetch = async () => { calls++; return { ok: true, status: 200, json: async () => ({ embedding: { values: [0.1, 0.2, 0.3] } }) }; };
    try {
      await emb.getEmbeddingsBatch([{ text: 'a'.repeat(40) }, { text: 'b'.repeat(40) }, { text: 'c'.repeat(40) }], 'RETRIEVAL_DOCUMENT', 2, undefined, { userId: id, source: 'kb_indexing', refId: 'kb-1' });
      await emb.getEmbedding('question one', 'RETRIEVAL_QUERY', undefined, { userId: id, source: 'kb_search' });
      await emb.getEmbedding('question one', 'RETRIEVAL_QUERY', undefined, { userId: id, source: 'kb_search' });
    } finally {
      global.fetch = origFetch;
      emb.clearEmbeddingCache();
    }
    await GeminiUsageMeter.flush();
    assert.strictEqual(calls, 4, 'the repeated question came from the cache');
    const idx = await prisma.geminiUsageEvent.findMany({ where: { userId: id, source: 'kb_indexing' } });
    assert.strictEqual(idx.length, 1, 'one record for the whole batch');
    assert.strictEqual(idx[0].requests, 3);
    assert.strictEqual(idx[0].inputTokens, 30);
    assert.strictEqual(idx[0].estimated, true);
    const search = await prisma.geminiUsageEvent.findMany({ where: { userId: id, source: 'kb_search' } });
    assert.strictEqual(search.length, 1, 'cache hit not recorded');
  });

  // Report fixtures: fixed tokens on two accounts, the chatbot and a customer key, inside today (IST).
  const R1 = await newUser();
  const R2 = await newUser();
  const now = new Date();
  await prisma.geminiUsageEvent.deleteMany({});
  await prisma.geminiUsageEvent.createMany({ data: [
    { userId: R1, source: 'voice_call', model: 'models/gemini-3.8-live', keyOwner: 'platform', inputTokens: 1_000_000, outputTokens: 500_000, audioInputTokens: 800_000, audioOutputTokens: 500_000, totalTokens: 1_500_000, requests: 10, createdAt: now },
    { userId: R1, source: 'call_report', model: 'gemini-3.6-flash', keyOwner: 'platform', inputTokens: 2_000_000, outputTokens: 0, totalTokens: 2_000_000, requests: 4, createdAt: now },
    { userId: R2, source: 'prompt_coach', model: 'gemini-3.6-flash', keyOwner: 'customer', inputTokens: 9_000_000, outputTokens: 0, totalTokens: 9_000_000, requests: 1, createdAt: now },
    { userId: null, source: 'website_chat_text', model: 'gemini-3.6-flash', keyOwner: 'platform', inputTokens: 1_000_000, outputTokens: 1_000_000, totalTokens: 2_000_000, requests: 50, createdAt: now },
    { userId: R1, source: 'voice_call', model: 'models/gemini-3.8-live', keyOwner: 'platform', inputTokens: 7, outputTokens: 7, totalTokens: 14, requests: 1, createdAt: new Date(now.getTime() - 200 * 86_400_000) },
  ] });
  const ctx = { staff: OWNER, reason: 'test price list' };

  await test('G5 reports: totals, features, models, IST days, ranked accounts; costs only for our key', async () => {
    await report.savePriceList({
      'models/gemini-3.8-live': { inputPerM: 1, outputPerM: 2, audioInputPerM: 3, audioOutputPerM: 10 },
      'gemini-3.6-flash': { inputPerM: 0.5, outputPerM: 1.5 },
    }, ctx);
    const o = await report.usageOverview({ days: 30 });
    assert.strictEqual(o.total.totalTokens, 14_500_000, 'the 200-day-old record is outside the period');
    assert.strictEqual(o.total.customerKeyTokens, 9_000_000);
    assert.strictEqual(o.total.platformTokens, 5_500_000);
    // voice: 0.2M text in x1 + 0.8M audio in x3 + 0.5M audio out x10 = 0.2 + 2.4 + 5 = 7.6
    // report: 2M x 0.5 = 1; chatbot: 1M x 0.5 + 1M x 1.5 = 2; customer key: not ours.
    assert.strictEqual(o.total.costUsd, 10.6);
    const voice = o.bySource.find((s) => s.source === 'voice_call');
    assert.strictEqual(voice.costUsd, 7.6);
    assert.strictEqual(o.bySource.find((s) => s.source === 'prompt_coach').costUsd, 0, 'customer key costs us nothing');
    assert.strictEqual(o.byDay.length, 30);
    const todayIst = new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
    assert.strictEqual(o.byDay[o.byDay.length - 1].day, todayIst, 'last bucket is today in IST');
    assert.strictEqual(o.byDay[o.byDay.length - 1].totalTokens, 14_500_000);
    const chat = await report.usageOverview({ days: 30, sources: report.CHATBOT_SOURCES });
    assert.strictEqual(chat.total.totalTokens, 2_000_000);
    assert.strictEqual(chat.total.costUsd, 2);
    const acc = await report.usageByAccount({ days: 30, page: 1, pageSize: 10 });
    assert.deepStrictEqual(acc.accounts.map((a) => a.userId), [R2, R1], 'ranked by tokens; chatbot (no account) excluded');
    assert.ok(acc.accounts[0].email.startsWith('usage-'));
    const one = await report.usageForAccount(R1, 30);
    assert.strictEqual(one.total.totalTokens, 3_500_000);
    assert.strictEqual(one.recent.length, 2);
    const search = await report.usageByAccount({ days: 30, page: 1, pageSize: 10, q: R2 });
    assert.deepStrictEqual(search.accounts.map((a) => a.userId), [R2]);
    const none = await report.usageByAccount({ days: 30, page: 1, pageSize: 10, q: 'nobody-matches-this' });
    assert.strictEqual(none.total, 0);
  });

  await test('G6 price list: validated, audited; a model without a price gives no cost, never a guess', async () => {
    assert.strictEqual(report.validatePriceList({ m: { inputPerM: 1 } }).ok, false, 'output price required');
    assert.strictEqual(report.validatePriceList({ 'bad name!': { inputPerM: 1, outputPerM: 1 } }).ok, false);
    assert.strictEqual(report.validatePriceList({ m1: { inputPerM: -1, outputPerM: 1 } }).ok, false);
    assert.strictEqual(report.validatePriceList([]).ok, false);
    await report.savePriceList({ 'gemini-3.6-flash': { inputPerM: 0.5, outputPerM: 1.5 } }, ctx);
    const audit = await prisma.adminAuditLog.findFirst({ where: { action: 'platform:ai_pricing_update' }, orderBy: { createdAt: 'desc' } });
    assert.ok(audit && audit.reason === 'test price list');
    const o = await report.usageOverview({ days: 30 });
    assert.strictEqual(o.total.costUsd, null, 'voice model has no price: total cost unknown');
    assert.deepStrictEqual(o.total.unpricedModels, ['models/gemini-3.8-live']);
    assert.strictEqual(o.bySource.find((s) => s.source === 'call_report').costUsd, 1, 'priced groups still show cost');
  });

  await test('G7 admin routes: permissions, limits, chatbot section', async () => {
    const { adminRouter } = require('../dist/routes/adminRoutes');
    const layer = (m, p) => adminRouter.stack.find((l) => l.route && l.route.path === p && l.route.methods[m]);
    const handler = (m, p) => { const l = layer(m, p); return l.route.stack[l.route.stack.length - 1].handle; };
    for (const [m, p] of [['get', '/ai-usage'], ['get', '/ai-usage/accounts'], ['get', '/ai-usage/accounts/:id'], ['put', '/ai-usage/pricing']]) {
      assert.ok(layer(m, p), `${m} ${p} exists`);
      assert.strictEqual(layer(m, p).route.stack.length, 2, `${m} ${p} has a staff permission check`);
    }
    const { hasPermission } = require('../dist/admin/permissions');
    if (typeof hasPermission === 'function') {
      assert.strictEqual(hasPermission('sales', 'settings:manage'), false, 'sales cannot change prices');
    }
    const ov = await call(handler('get', '/ai-usage'), { query: { days: '999' }, staff: OWNER });
    assert.strictEqual(ov.statusCode, 200);
    assert.strictEqual(ov.body.data.days, 90, 'period capped at 90 days');
    assert.strictEqual(ov.body.data.chatbot.total.totalTokens, 2_000_000);
    const bad = await call(handler('get', '/ai-usage/accounts/:id'), { params: { id: "x' OR 1=1" }, staff: OWNER });
    assert.strictEqual(bad.statusCode, 400);
    const missing = await call(handler('get', '/ai-usage/accounts/:id'), { params: { id: crypto.randomUUID() }, staff: OWNER });
    assert.strictEqual(missing.statusCode, 404);
    const noReason = await call(handler('put', '/ai-usage/pricing'), { body: { rates: {} }, staff: OWNER });
    assert.strictEqual(noReason.statusCode, 400);
    const ok = await call(handler('put', '/ai-usage/pricing'), { body: { rates: { 'gemini-3.6-flash': { inputPerM: 0.3, outputPerM: 2.5 } }, reason: 'Google price update' }, staff: OWNER });
    assert.strictEqual(ok.statusCode, 200);
    assert.strictEqual(ok.body.data.rates['gemini-3.6-flash'].outputPerM, 2.5);
    const page = await call(handler('get', '/ai-usage/accounts'), { query: { pageSize: '5000' }, staff: OWNER });
    assert.strictEqual(page.body.data.pageSize, 100, 'page size capped');
  });

  await test('G8 metering never throws or blocks; a database failure keeps the records for the next try', async () => {
    const orig = prisma.geminiUsageEvent.createMany;
    prisma.geminiUsageEvent.createMany = async () => { throw new Error('db down'); };
    try {
      GeminiUsageMeter.record({ userId: null, source: 'other', model: 'm', keyOwner: 'platform', inputTokens: 5, refId: 'retry-1' });
      GeminiUsageMeter.record({ userId: null, source: 'not-a-source', model: '', keyOwner: 'weird', inputTokens: -5, refId: 'retry-2' });
      await GeminiUsageMeter.flush();
      assert.strictEqual(GeminiUsageMeter.pendingForTests(), 2, 'kept for retry');
    } finally {
      prisma.geminiUsageEvent.createMany = orig;
    }
    await GeminiUsageMeter.flush();
    assert.strictEqual(GeminiUsageMeter.pendingForTests(), 0);
    const r2 = await prisma.geminiUsageEvent.findFirst({ where: { refId: 'retry-2' } });
    assert.strictEqual(r2.source, 'other', 'unknown feature names are filed under other');
    assert.strictEqual(r2.keyOwner, 'platform');
    assert.strictEqual(r2.inputTokens, 0, 'negative counts are never stored');
    assert.strictEqual(tokensFromGoogleUsage(null), null);
  });

  if (savedKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = savedKey;
  await prisma.geminiUsageEvent.deleteMany({});
  await prisma.adminSetting.deleteMany({ where: { key: 'platform.geminiPricing' } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  console.log(`GEMINI USAGE: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed`);
  await prisma.$disconnect();
  process.exit(passed === total ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
