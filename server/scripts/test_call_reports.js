require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Call reports (owner 2026-11-26: "the AI agent is an employee; its reports must be accurate").
 * Production code only; the AI model is replaced through the shared helper's test transport.
 *  A. the report is built from the COMPLETE transcript (last turns saved before it is queued).
 *  B. the analysis engine: verified outcomes, full AI report, JSON + retries, right template.
 *  C. the dashboard numbers: no double counting, no invented averages, filtered by call date.
 *  D. "re-analyse the last 30 days": Enterprise only, 6 runs per calendar month (IST), strictly.
 */
const assert = require('assert');
const crypto = require('crypto');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}

async function main() {
  const { prisma } = require('../dist/lib/prisma');
  const { TurnAggregator } = require('../dist/runtime/TurnAggregator');
  const { CallFinalizer, REPORT_SETTLE_SECONDS } = require('../dist/services/CallFinalizer');
  console.log('\n--- CALL REPORTS ---');
  const users = [];
  const newUser = async () => {
    const id = crypto.randomUUID();
    users.push(id);
    await prisma.user.create({ data: { id, email: `cr-${id.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Report Test', passwordHash: 'x', accountType: 'developer' } });
    const agent = await prisma.agent.create({ data: { userId: id, name: 'Lotus Dental Receptionist', status: 'active', systemPrompt: 'You are the receptionist of a dental clinic.' } });
    const general = await prisma.agent.create({ data: { userId: id, name: 'My Assistant', status: 'active', systemPrompt: 'Help callers politely.' } });
    return { id, agentId: agent.id, generalAgentId: general.id };
  };

  try {
    await test('A1 call end waits until the last transcript turns are saved', async () => {
      const saved = [];
      const agg = new TurnAggregator('call-test', Date.now(), 1500, {
        publish: () => {},
        transcriptManager: { addUtterance: async (_c, speaker, text) => { await new Promise((r) => setTimeout(r, 300)); saved.push(`${speaker}:${text}`); } },
      });
      agg.handleFragment('user', 'Please do not call me again', false);
      const done = agg.destroy();
      assert.ok(done && typeof done.then === 'function', 'destroy() returns a promise');
      await done;
      assert.deepStrictEqual(saved, ['user:Please do not call me again'], 'the final caller words are saved before the call is finalized');
    });

    await test(`A2 the report job waits ${REPORT_SETTLE_SECONDS} s after the call ends (carrier webhook can arrive before the stream closes)`, async () => {
      const u = await newUser();
      const call = await prisma.call.create({ data: { userId: u.id, agentId: u.agentId, recipientPhoneNumber: '+919812345678', status: 'completed' } });
      const before = Date.now();
      await CallFinalizer.onCallFinalized(call.id);
      const job = await prisma.analysisJob.findUnique({ where: { callId: call.id } });
      assert.ok(job, 'job queued');
      const waitMs = job.nextRunAt.getTime() - before;
      assert.ok(waitMs >= (REPORT_SETTLE_SECONDS - 2) * 1000, `job runs after the settle time (waits ${waitMs} ms)`);
      assert.ok(REPORT_SETTLE_SECONDS >= 10 && REPORT_SETTLE_SECONDS <= 60);
      await CallFinalizer.onCallFinalized(call.id);
      assert.strictEqual(await prisma.analysisJob.count({ where: { callId: call.id } }), 1, 'still one job (idempotent)');
    });

    // ── B. The analysis engine (production AnalysisService; only the model's network call is faked) ──
    const { AnalysisService, AGENT_TEMPLATE_RULES } = require('../dist/services/AnalysisService');
    const { REPORT_BLUEPRINTS } = require('../dist/config/reportBlueprints');
    const { setTextModelTransportForTests } = require('../dist/services/ai/textModel');
    const { verifyEvidenceGrounding } = require('../dist/utils/evidenceValidator');
    const { ANALYSIS_FAILED_SUMMARY } = require('../dist/workers/AnalysisWorker');
    process.env.GEMINI_API_KEY = 'test-only-platform-key';
    let modelCalls = [];
    let modelReply = null;
    setTextModelTransportForTests({ generate: async (req) => { modelCalls.push(req); return typeof modelReply === 'function' ? modelReply(req) : modelReply; } });

    // A general agent (tpl-0: Resolved / Follow-up Required / Not Interested / Unclear).
    const callWith = async (u, lines, events = []) => {
      const call = await prisma.call.create({ data: { userId: u.id, agentId: u.generalAgentId, recipientPhoneNumber: '+919812345678', status: 'completed', durationSeconds: 95, startTime: new Date(Date.now() - 95000), endReason: 'completed' } });
      for (let i = 0; i < lines.length; i++) {
        await prisma.transcriptSegment.create({ data: { callId: call.id, speaker: lines[i][0], content: lines[i][1], sequenceNumber: i + 1, startTime: i * 5 } });
      }
      for (const [eventType, payload] of events) await prisma.callEvent.create({ data: { callId: call.id, eventType, payload: JSON.stringify(payload) } });
      return call.id;
    };
    const conversation = [
      ['agent', 'Hello, this is Asha from Kesar Naturals. Am I speaking with the customer?'],
      ['user', 'Yes, Ramesh Kumar here.'],
      ['agent', 'Thank you. You asked about your order.'],
      ['user', 'Please connect me to a person, I want to discuss the bulk price.'],
    ];
    const aiReport = (label, extra = {}) => JSON.stringify({
      resultLabel: label, confidence: 0.9, sentiment: 'Positive',
      summary: 'Ramesh Kumar asked about bulk pricing for his order and wanted to speak to a person.',
      fields: { callerName: 'Ramesh Kumar', primaryTopic: 'bulk pricing' },
      evidence: { callerName: { quote: 'Yes Ramesh Kumar here', segmentIndex: 1 }, primaryTopic: { quote: 'discuss the bulk price', segmentIndex: 3 } },
      ...extra,
    });
    const result = (callId) => prisma.callResult.findUnique({ where: { callId } });

    await test('B1 a transfer is recognised from the event the runtime writes (transfer_to_human), and the call still gets a full AI report', async () => {
      const u = await newUser();
      modelReply = aiReport('Follow-up Required');
      const id = await callWith(u, conversation, [['transfer_to_human', { transferId: 't1', destination: 'Sales desk' }]]);
      await AnalysisService.processCall(id);
      const r = await result(id);
      assert.strictEqual(r.resultLabel, 'Transferred', 'verified event decides the label');
      assert.strictEqual(r.confidence, 1);
      assert.ok(/bulk pricing/.test(r.summary), `the AI summary is kept, not a fixed sentence: "${r.summary}"`);
      assert.strictEqual(r.fields.callerName, 'Ramesh Kumar', 'extracted fields are kept');
      assert.strictEqual(r.fields.transferred, true);
    });

    await test('B2 an opt-out is recorded as an event by the runtime and read by the report (the end reason is stored as "completed")', async () => {
      const src = require('fs').readFileSync(require('path').join(__dirname, '../src/core/orchestrator/CallOrchestrator.ts'), 'utf8');
      assert.ok(src.includes("eventType: 'opt_out'"), 'the orchestrator writes an opt_out event');
      const u = await newUser();
      modelReply = aiReport('Not Interested');
      const id = await callWith(u, conversation, [['opt_out', { reason: 'opt_out' }]]);
      await AnalysisService.processCall(id);
      const r = await result(id);
      assert.deepStrictEqual([r.resultLabel, r.fields.optOut, r.confidence], ['Opted Out', true, 1]);
      assert.ok(/Ramesh/.test(r.summary));
    });

    await test('B3 a booking made by the calendar tool gives the booked label AND the conversation details', async () => {
      const u = await newUser();
      modelReply = aiReport('Resolved');
      const id = await callWith(u, conversation, [['tool_call', { toolName: 'schedule_event', success: true, startTime: new Date().toISOString() }]]);
      await AnalysisService.processCall(id);
      const r = await result(id);
      assert.strictEqual(r.fields.bookingConfirmed, true);
      assert.strictEqual(r.fields.callerName, 'Ramesh Kumar');
      assert.strictEqual(r.resultLabel, 'Booked', 'verified booking label (General template has no booking label of its own)');
      assert.ok(typeof r.score === 'number' && r.score >= 0 && r.score <= 100, 'score computed by the template rubric from the captured fields (no longer a fixed 100)');
      assert.ok(/bulk pricing/.test(r.summary));
    });

    await test('B4 an "Unclear" (or off-list) label never throws away the AI summary', async () => {
      const u = await newUser();
      for (const label of ['Unclear', 'Something Invented']) {
        modelReply = aiReport(label);
        const id = await callWith(u, conversation);
        await AnalysisService.processCall(id);
        const r = await result(id);
        assert.ok(/bulk pricing/.test(r.summary), `${label}: summary kept ("${r.summary}")`);
        assert.strictEqual(r.resultLabel, 'Unclear');
        assert.strictEqual(r.status, 'needs_review', 'an unclear outcome is sent for review');
      }
    });

    await test('B5 the model is asked for JSON, with the report model list (fallback included), via the shared helper', async () => {
      const u = await newUser();
      modelCalls = [];
      modelReply = aiReport('Resolved');
      const id = await callWith(u, conversation);
      await AnalysisService.processCall(id);
      assert.ok(modelCalls.length >= 1);
      assert.strictEqual(modelCalls[0].json, true, 'JSON output mode');
      assert.strictEqual(modelCalls[0].temperature, 0);
      const r = await result(id);
      assert.deepStrictEqual([r.resultLabel, r.status], ['Resolved', 'completed']);
      assert.ok(r.model && r.model === modelCalls[0].model, `the model that answered is recorded (${r.model})`);
    });

    await test('B6 an unreadable model answer is retried by the worker, never saved as a garbage report', async () => {
      const u = await newUser();
      modelReply = 'Sure! Here is the report: label is Resolved';
      const id = await callWith(u, conversation);
      let err = null;
      try { await AnalysisService.processCall(id); } catch (e) { err = e; }
      assert.ok(err && /unreadable/i.test(err.message), 'thrown so the worker retries with backoff');
      assert.strictEqual(await result(id), null, 'nothing saved');
    });

    await test('B7 a report that fails for good shows a plain message, never the internal error', async () => {
      assert.ok(!/timed out|gemini|model|stack/i.test(ANALYSIS_FAILED_SUMMARY), ANALYSIS_FAILED_SUMMARY);
      const src = require('fs').readFileSync(require('path').join(__dirname, '../src/workers/AnalysisWorker.ts'), 'utf8');
      assert.ok(!src.includes('summary: err.message'), 'the error text is not used as the summary');
      const routes = require('fs').readFileSync(require('path').join(__dirname, '../src/routes/reports.ts'), 'utf8');
      assert.ok(!routes.includes('lastError: job.lastError,'), 'the report API does not send the raw job error');
    });

    await test('B8 every template is chosen by its own role, and common prompt words do not pick the wrong one', async () => {
      const names = {
        'tpl-15': 'Loan EMI Collections Agent', 'tpl-14': 'Banking KYC Reminder', 'tpl-13': 'Insurance Policy Renewal Desk',
        'tpl-12': 'Recruitment Pre-screening Bot', 'tpl-5': 'Dental Clinic Scheduler', 'tpl-2': 'Medical Clinic Receptionist',
        'tpl-11': 'Car Dealership Test Drive Booking', 'tpl-7': 'Real Estate Inbound Qualifier', 'tpl-10': 'Restaurant Reservation & Takeout',
        'tpl-9': 'E-commerce Order Status & Returns', 'tpl-8': 'SaaS Free Trial Onboarding', 'tpl-6': 'Home Services Booking (AC repair, plumbing)',
        'tpl-4': 'Win-back & Churn Reactivation', 'tpl-3': 'B2B Sales Lead Qualifier', 'tpl-1': 'Front Desk Receptionist', 'tpl-0': 'My Assistant',
      };
      assert.deepStrictEqual(Object.keys(names).sort(), Object.keys(REPORT_BLUEPRINTS).sort(), 'every template is covered');
      for (const [id] of AGENT_TEMPLATE_RULES) assert.ok(REPORT_BLUEPRINTS[id], `${id} exists`);
      for (const [want, name] of Object.entries(names)) {
        const got = AnalysisService.resolveBlueprint({ name, systemPrompt: '' }, []).templateId;
        assert.strictEqual(got, want, `"${name}" -> ${got} (${REPORT_BLUEPRINTS[got].templateName}), expected ${want} (${REPORT_BLUEPRINTS[want].templateName})`);
      }
      const clinic = { name: 'Lotus Dental Receptionist', systemPrompt: 'We are open 24 hr. In order to help, in the event of pain, offer our premium service and review your appointment.' };
      const pricingCall = [{ content: 'What is the pricing for a cleaning?' }, { content: 'Can I schedule a demo?' }];
      assert.strictEqual(AnalysisService.resolveBlueprint(clinic, pricingCall).templateId, 'tpl-5', 'the agent decides, not words spoken in one call');
    });

    await test('B9 evidence ignores punctuation/spacing but still needs the same words (Hindi included)', async () => {
      const segs = [{ speaker: 'user', content: 'Yes, Ramesh Kumar here.' }, { speaker: 'user', content: 'मेरा नाम रमेश है।' }];
      assert.ok(verifyEvidenceGrounding('yes ramesh kumar here', segs).isValid, 'comma/full stop differences');
      assert.ok(verifyEvidenceGrounding('मेरा नाम रमेश', segs).isValid, 'Hindi with vowel signs');
      assert.ok(!verifyEvidenceGrounding('yes suresh kumar here', segs).isValid, 'different words are still rejected');
    });

    setTextModelTransportForTests(null);

    // ── C. The dashboard numbers (production GET /api/v2/reports/summary handler) ──
    const reportsRouter = require('../dist/routes/reports').default;
    const summaryHandler = reportsRouter.stack.find((l) => l.route && l.route.path === '/summary' && l.route.methods.get).route.stack.slice(-1)[0].handle;
    const summary = (workspaceId, query = {}) => new Promise((resolve, reject) => {
      const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve(b.data); return this; } };
      Promise.resolve(summaryHandler({ effectiveWorkspaceId: workspaceId, userId: workspaceId, query, headers: {} }, res, reject)).catch(reject);
    });

    await test('C1 a permanently failed report counts once, not twice (failed job + failed result)', async () => {
      const u = await newUser();
      const c = await prisma.call.create({ data: { userId: u.id, agentId: u.agentId, recipientPhoneNumber: '+919812345678', status: 'completed' } });
      await prisma.analysisJob.create({ data: { callId: c.id, workspaceId: u.id, agentId: u.agentId, status: 'failed', attempts: 5 } });
      await prisma.callResult.create({ data: { callId: c.id, workspaceId: u.id, agentId: u.agentId, status: 'failed', resultLabel: 'Analysis Failed', confidence: 0, summary: ANALYSIS_FAILED_SUMMARY } });
      const s = await summary(u.id);
      assert.strictEqual(s.totalCalls, 1);
      assert.strictEqual(s.failedAnalysis, 1, `failed counted ${s.failedAnalysis} times`);
    });

    await test('C2 no data means "no data": averages are null, never an invented 0.85 / 0', async () => {
      const u = await newUser();
      const s = await summary(u.id);
      assert.deepStrictEqual([s.avgScore, s.avgConfidence], [null, null]);
      const c = await prisma.call.create({ data: { userId: u.id, agentId: u.agentId, recipientPhoneNumber: '+919812345678', status: 'completed' } });
      await prisma.callResult.create({ data: { callId: c.id, workspaceId: u.id, agentId: u.agentId, status: 'completed', resultLabel: 'No Answer', confidence: 1, score: null } });
      const s2 = await summary(u.id);
      assert.strictEqual(s2.avgConfidence, 1, 'confidence averages every analysed report, scored or not');
      assert.strictEqual(s2.avgScore, null, 'no scored report -> no average score');
    });

    await test('C3 the date filter uses the CALL date: a call made on the day counts on that day even if analysed after midnight', async () => {
      const u = await newUser();
      const day = '2026-03-10';
      const callAt = new Date('2026-03-10T18:20:00.000Z'); // 23:50 IST on 10 March
      const analysedAt = new Date('2026-03-10T18:45:00.000Z'); // 00:15 IST on 11 March
      const c = await prisma.call.create({ data: { userId: u.id, agentId: u.agentId, recipientPhoneNumber: '+919812345678', status: 'completed', createdAt: callAt } });
      await prisma.callResult.create({ data: { callId: c.id, workspaceId: u.id, agentId: u.agentId, status: 'completed', resultLabel: 'Resolved', confidence: 0.9, score: 80, createdAt: analysedAt } });
      const s = await summary(u.id, { dateFrom: day, dateTo: day, timezone: 'Asia/Kolkata' });
      assert.deepStrictEqual([s.totalCalls, s.analyzedCalls, s.labelDistribution.Resolved], [1, 1, 1], JSON.stringify(s));
      const next = await summary(u.id, { dateFrom: '2026-03-11', dateTo: '2026-03-11', timezone: 'Asia/Kolkata' });
      assert.deepStrictEqual([next.totalCalls, next.analyzedCalls], [0, 0], 'not counted on the next day');
    });

    // ── D. "Re-analyse the last 30 days": Enterprise only, 6 runs per calendar month (IST) ──
    const rr = require('../dist/services/ReportReanalysisService');
    const plannedUser = async (accountType, extra = {}) => {
      const id = crypto.randomUUID();
      users.push(id);
      await prisma.user.create({ data: { id, email: `rr-${id.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Reanalysis', passwordHash: 'x', accountType, planExpiresAt: new Date(Date.now() + 20 * 86400000), ...extra } });
      const agent = await prisma.agent.create({ data: { userId: id, name: 'My Assistant', status: 'active', systemPrompt: 'x' } });
      return { id, agentId: agent.id };
    };
    const reportedCall = async (u, { daysAgo = 1, reviewStatus = 'unreviewed' } = {}) => {
      const c = await prisma.call.create({ data: { userId: u.id, agentId: u.agentId, recipientPhoneNumber: '+919812345678', status: 'completed', createdAt: new Date(Date.now() - daysAgo * 86400000) } });
      await prisma.callResult.create({ data: { callId: c.id, workspaceId: u.id, agentId: u.agentId, status: 'completed', resultLabel: 'Resolved', confidence: 0.9, reviewStatus } });
      await prisma.analysisJob.create({ data: { callId: c.id, workspaceId: u.id, agentId: u.agentId, status: 'completed', attempts: 1 } });
      return c.id;
    };
    const finishJobs = (u) => prisma.analysisJob.updateMany({ where: { workspaceId: u.id }, data: { status: 'completed' } });
    const refusal = async (fn) => { try { await fn(); return null; } catch (e) { return e.code || e.message; } };
    const startHandler = reportsRouter.stack.find((l) => l.route && l.route.path === '/reanalyze-recent' && l.route.methods.post).route.stack.slice(-1)[0].handle;
    const post = (workspaceId) => new Promise((resolve, reject) => {
      const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ statusCode: this.statusCode, body: b }); return this; } };
      Promise.resolve(startHandler({ effectiveWorkspaceId: workspaceId, userId: workspaceId, headers: {}, body: {} }, res, reject)).catch(reject);
    });

    await test('D1 every plan except an active Enterprise plan is refused (403), and nothing is queued', async () => {
      for (const type of ['free', 'trial', 'starter', 'developer', 'professional']) {
        const u = await plannedUser(type);
        await reportedCall(u);
        const r = await post(u.id);
        assert.deepStrictEqual([r.statusCode, r.body.code], [403, 'PLAN_NOT_INCLUDED'], `${type}: ${JSON.stringify(r.body)}`);
        assert.strictEqual(await prisma.analysisJob.count({ where: { workspaceId: u.id, status: 'pending' } }), 0);
        assert.strictEqual(await prisma.reportReanalysisRun.count({ where: { workspaceId: u.id } }), 0);
      }
      const expired = await plannedUser('enterprise', { planExpiresAt: new Date(Date.now() - 1000) });
      await reportedCall(expired);
      assert.strictEqual(await refusal(() => rr.startBulkReanalysis(expired.id, expired.id)), 'PLAN_NOT_INCLUDED', 'expired Enterprise plan');
      const suspended = await plannedUser('enterprise', { accountStatus: 'suspended' });
      await reportedCall(suspended);
      assert.strictEqual(await refusal(() => rr.startBulkReanalysis(suspended.id, suspended.id)), 'PLAN_NOT_INCLUDED', 'suspended account');
    });

    await test('D2 Enterprise: exactly 6 runs a month; the 7th is refused (403, exact message); the status counts down', async () => {
      const u = await plannedUser('enterprise');
      await reportedCall(u);
      for (let i = 1; i <= 6; i++) {
        const r = await post(u.id);
        assert.strictEqual(r.statusCode, 200, `run ${i}: ${JSON.stringify(r.body)}`);
        assert.deepStrictEqual([r.body.data.queued, r.body.data.counted, r.body.data.status.used, r.body.data.status.remaining], [1, true, i, 6 - i]);
        await finishJobs(u);
      }
      const seventh = await post(u.id);
      assert.deepStrictEqual([seventh.statusCode, seventh.body.code, seventh.body.data.remaining], [403, 'MONTHLY_LIMIT_REACHED', 0]);
      assert.ok(/all 6/.test(seventh.body.error), seventh.body.error);
      assert.strictEqual(await prisma.reportReanalysisRun.count({ where: { workspaceId: u.id } }), 6);
    });

    await test('D3 two runs started at the same moment can never make a 7th (database unique slot)', async () => {
      const u = await plannedUser('enterprise');
      await reportedCall(u);
      const { key } = rr.istMonth();
      for (let n = 1; n <= 5; n++) await prisma.reportReanalysisRun.create({ data: { workspaceId: u.id, monthKey: key, runNumber: n, callsQueued: 1, createdAt: new Date(Date.now() - 2 * 86400000) } });
      const outcomes = await Promise.all([1, 2, 3].map(() => rr.startBulkReanalysis(u.id, u.id).then(() => 'ok', (e) => e.code)));
      assert.strictEqual(outcomes.filter((o) => o === 'ok').length, 1, `exactly one wins: ${outcomes}`);
      assert.ok(outcomes.every((o) => ['ok', 'CONCURRENT_RUN', 'MONTHLY_LIMIT_REACHED', 'RUN_IN_PROGRESS'].includes(o)), String(outcomes));
      assert.strictEqual(await prisma.reportReanalysisRun.count({ where: { workspaceId: u.id, monthKey: key } }), 6, 'never 7');
    });

    await test('D3b the race itself: slot 6 taken by a parallel run while this one counted 5 -> refused by the unique key, nothing queued', async () => {
      const u = await plannedUser('enterprise');
      await reportedCall(u);
      const { key } = rr.istMonth();
      // Runs 1-4 plus slot 6 (committed by a parallel request): this request counts 5 and claims 6.
      for (const n of [1, 2, 3, 4, 6]) await prisma.reportReanalysisRun.create({ data: { workspaceId: u.id, monthKey: key, runNumber: n, callsQueued: 1, createdAt: new Date(Date.now() - 2 * 86400000) } });
      const before = await prisma.reportReanalysisRun.count({ where: { runNumber: { lte: 6 }, workspaceId: u.id } });
      assert.strictEqual(before, 5);
      assert.strictEqual(await refusal(() => rr.startBulkReanalysis(u.id, u.id)), 'CONCURRENT_RUN');
      assert.strictEqual(await prisma.analysisJob.count({ where: { workspaceId: u.id, status: 'pending' } }), 0, 'the refused run queued nothing (rolled back)');
      assert.strictEqual(await prisma.reportReanalysisRun.count({ where: { workspaceId: u.id } }), 5);
    });

    await test('D4 a run with nothing to re-analyse does not use a run', async () => {
      const u = await plannedUser('enterprise');
      const r = await post(u.id);
      assert.deepStrictEqual([r.statusCode, r.body.data.queued, r.body.data.counted, r.body.data.status.used], [200, 0, false, 0]);
      assert.strictEqual(await prisma.reportReanalysisRun.count({ where: { workspaceId: u.id } }), 0);
    });

    await test('D5 only calls of the last 30 days; human-corrected reports are never touched', async () => {
      const u = await plannedUser('enterprise');
      const recent = await reportedCall(u, { daysAgo: 2 });
      const old = await reportedCall(u, { daysAgo: 45 });
      const corrected = await reportedCall(u, { daysAgo: 3, reviewStatus: 'corrected' });
      const { queued } = await rr.startBulkReanalysis(u.id, u.id);
      assert.strictEqual(queued, 1);
      const status = async (callId) => (await prisma.analysisJob.findUnique({ where: { callId } })).status;
      assert.deepStrictEqual([await status(recent), await status(old), await status(corrected)], ['pending', 'completed', 'completed']);
      assert.strictEqual(rr.BULK_REANALYSIS_MAX_CALLS, 1000, 'AI cost cap per run');
    });

    await test('D6 a new run is refused while the previous one is still working', async () => {
      const u = await plannedUser('enterprise');
      await reportedCall(u);
      await rr.startBulkReanalysis(u.id, u.id);
      assert.strictEqual(await refusal(() => rr.startBulkReanalysis(u.id, u.id)), 'RUN_IN_PROGRESS');
      assert.strictEqual((await rr.bulkReanalysisStatus(u.id)).used, 1, 'the refused click used nothing');
      await finishJobs(u);
      assert.strictEqual(await refusal(() => rr.startBulkReanalysis(u.id, u.id)), null, 'allowed once it has finished');
    });

    await test('D7 the owner account is not limited (and is not on a plan)', async () => {
      const owner = await plannedUser('admin', { email: `owner-${crypto.randomUUID().slice(0, 8)}@claritiy-test.co.in` });
      await reportedCall(owner);
      for (let i = 0; i < 8; i++) {
        assert.strictEqual((await rr.startBulkReanalysis(owner.id, owner.id)).queued, 1, `owner run ${i + 1}`);
        await finishJobs(owner);
      }
      const s = await rr.bulkReanalysisStatus(owner.id);
      assert.deepStrictEqual([s.allowed, s.unlimited, s.remaining], [true, true, null]);
    });

    await test('D8 the month is the calendar month in India time', async () => {
      assert.strictEqual(rr.istMonth(new Date('2026-11-30T18:29:00Z')).key, '2026-11', '23:59 IST on 30 Nov');
      assert.strictEqual(rr.istMonth(new Date('2026-11-30T18:30:00Z')).key, '2026-12', '00:00 IST on 1 Dec');
      assert.strictEqual(rr.istMonth(new Date('2026-11-15T00:00:00Z')).resetsAt.toISOString(), '2026-11-30T18:30:00.000Z');
      assert.strictEqual(rr.istMonth(new Date('2026-12-20T00:00:00Z')).key, '2026-12');
      assert.strictEqual(rr.istMonth(new Date('2026-12-31T18:30:00Z')).key, '2027-01', 'year change');
    });
  } finally {
    await prisma.reportReanalysisRun.deleteMany({ where: { workspaceId: { in: users } } }).catch(() => {});
    await prisma.analysisJob.deleteMany({ where: { workspaceId: { in: users } } }).catch(() => {});
    await prisma.callResult.deleteMany({ where: { call: { userId: { in: users } } } }).catch(() => {});
    await prisma.callResult.deleteMany({ where: { workspaceId: { in: users } } }).catch(() => {});
    await prisma.callEvent.deleteMany({ where: { call: { userId: { in: users } } } }).catch(() => {});
    await prisma.transcriptSegment.deleteMany({ where: { call: { userId: { in: users } } } }).catch(() => {});
    await prisma.call.deleteMany({ where: { userId: { in: users } } }).catch(() => {});
    await prisma.agent.deleteMany({ where: { userId: { in: users } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => {});
    await prisma.$disconnect().catch(() => {});
  }
  console.log(`CALL REPORTS: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed`);
  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
