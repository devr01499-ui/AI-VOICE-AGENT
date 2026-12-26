require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * "After the call" follow-ups of conversational agents and the flow builder's AI assistant (owner
 * 2026-12-24, docs/WORKFLOWS_DESIGN.md). Production code against the test database; only Razorpay's
 * HTTPS answers (fetch), the AI model (text-model transport) and the knowledge search are stubbed.
 *  - graph checks: one start, nothing links into start, every step reachable, known branches only
 *  - Growth plan and above, one set per agent, at most 5 agents switched on, own agents/apps only
 *  - app keys stored encrypted, never returned, and scoped to the account
 *  - runs: rule decisions, notify, parallel branches, timed waits, payment link (idempotent reference)
 *  - safety: opt-out skips the contact step, calls wait for calling hours, per-person daily caps,
 *    a restart between "placing" and "placed" adopts the call instead of dialling twice,
 *    a failed step without an "If it fails" link stops the run
 *  - starts: after each call of the agent (answered / not answered, once per call, never for calls
 *    the follow-ups placed), the event link (the agent calls first, same limits), test runs
 *  - rows of the removed Workflows page (no agent) are stopped and never run
 *  - AI assistant: Enterprise only, keeps what it was not asked to change, never invents numbers or
 *    agents, asks before removing most of the flow, grounded on the agent's knowledge base
 * Run: npm run test:workflows   (part of npm run test:security)
 */
const assert = require('assert');
const crypto = require('crypto');
const { prisma } = require('../dist/lib/prisma');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}

// Wednesday 2027-01-06 12:00 IST (inside the default calling and message hours).
const WED_NOON = new Date('2027-01-06T06:30:00.000Z');
const SUN_NOON = new Date('2027-01-10T06:30:00.000Z');
const MON_9AM = new Date('2027-01-11T03:30:00.000Z');

async function newUser(accountType = 'enterprise', extra = {}) {
  const id = crypto.randomUUID();
  await prisma.user.create({
    data: {
      id, email: `wf-${id.slice(0, 8)}@claritiy-test.co.in`, fullName: 'Workflow Test', passwordHash: 'x', accountType,
      planExpiresAt: new Date(Date.now() + 30 * 86400_000), callingBalanceMinutes: 100, minutesRemainingSeconds: 6000, ...extra,
    },
  });
  return id;
}
const newAgent = (userId, name = 'Workflow agent') => prisma.agent.create({ data: { userId, name, systemPrompt: 'You are helpful.' } });
const eventsOf = (userId) => prisma.workflowEvent.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } });

/**
 * Stands in for the carrier side of placing a call (no caller-ID number or carrier in tests): records
 * the call row exactly as the call service would and returns it, so the engine's own code runs.
 */
async function withCallPlacing(fn) {
  const { CallService } = require('../dist/services/CallService');
  const real = CallService.createCall;
  const placed = [];
  CallService.createCall = async (input) => {
    placed.push(input);
    const c = await prisma.call.create({ data: { userId: input.userId, agentId: input.agentId, recipientPhoneNumber: input.phoneNumber, status: 'queued', userData: JSON.stringify(input.userData || {}) } });
    return { id: c.id, callId: c.id, status: 'queued', phoneNumber: c.recipientPhoneNumber, agentId: c.agentId, createdAt: c.createdAt.toISOString() };
  };
  try { return await fn(placed); } finally { CallService.createCall = real; }
}

const node = (id, type, config = {}, label = id) => ({ id, type, label, config });
const edge = (from, to, branch = 'next') => ({ id: `${from}-${to}-${branch}`, from, to, branch });

/** Locks one run for a worker and runs its current step (isolates a test from other due runs). */
/** Runs the after-call scan and returns how many runs it started for this one account (the scan covers
 * every account in the test database, so other tests' calls never change the count). */
async function scanFor(userId, now) {
  const started = () => prisma.workflowRun.count({ where: { userId, triggerType: 'after_call', OR: [{ outcome: null }, { outcome: { not: 'not_started' } }] } });
  const before = await started();
  await require('../dist/workflows/WorkflowService').startAfterCalls(now);
  return (await started()) - before;
}

async function step(runId, now) {
  const worker = `test_${crypto.randomUUID()}`;
  await prisma.workflowRun.update({ where: { id: runId }, data: { lockedBy: worker, lockedAt: now } });
  await require('../dist/workflows/WorkflowEngine').processRun(runId, worker, now);
  return prisma.workflowRun.findUnique({ where: { id: runId } });
}
async function makeDue(runId, now) {
  await prisma.workflowRun.update({ where: { id: runId }, data: { nextRunAt: now } });
}

async function main() {
  console.log('\n--- WORKFLOWS ---');
  const types = require('../dist/workflows/types');
  const svc = require('../dist/workflows/WorkflowService');
  const engine = require('../dist/workflows/WorkflowEngine');
  const conns = require('../dist/workflows/connections');

  /** Saves an agent's follow-ups (a new agent unless one is given), switches them on, returns the row. */
  async function activeWorkflow(userId, graph, rules = {}, agentId = null) {
    const a = agentId || (await newAgent(userId, 'Follow-up owner')).id;
    await svc.saveFollowUps(userId, a, { name: 'Test flow', graph, rules });
    await svc.setFollowUpsStatus(userId, a, 'active');
    return prisma.workflow.findUnique({ where: { userId_agentId: { userId, agentId: a } } });
  }
  /** Starts one person on the account's latest follow-ups (as the call scan does, with no call to wait for). */
  async function listRun(userId, person) {
    const w = await prisma.workflow.findFirst({ where: { userId }, orderBy: { createdAt: 'desc' } });
    const r = await svc.startRun(w, person, 'after_call');
    assert.strictEqual(r.ok, true, r.reason);
    return prisma.workflowRun.findUnique({ where: { id: r.runId } });
  }

  await test('graph checks: one start, nothing into start, every step reachable, known branches', async () => {
    const bad = (g) => { try { types.parseGraph(g); return null; } catch (e) { assert.ok(e instanceof types.GraphError, e.message); return e.issues.join(' '); } };
    assert.ok(bad({ nodes: [node('a', 'notify', { message: 'x' })], edges: [] }), 'no start');
    assert.ok(bad({ nodes: [node('s', 'start'), node('s2', 'start')], edges: [] }), 'two starts');
    assert.ok(bad({ nodes: [node('s', 'start'), node('n', 'notify', { message: 'x' })], edges: [edge('s', 'n'), edge('n', 's')] }), 'link into start');
    assert.ok(bad({ nodes: [node('s', 'start'), node('n', 'notify', { message: 'x' })], edges: [] }), 'unreachable step');
    assert.ok(bad({ nodes: [node('s', 'start'), node('n', 'notify', { message: 'x' })], edges: [edge('s', 'n', 'maybe')] }), 'unknown branch');
    assert.ok(bad({ nodes: [node('s', 'start'), node('e', 'end'), node('n', 'notify', { message: 'x' })], edges: [edge('s', 'e'), edge('e', 'n')] }), 'link out of end');
    const ok = types.parseGraph({ nodes: [node('s', 'start'), node('n', 'notify', { message: 'Hi {{name}}' }), node('e', 'end')], edges: [edge('s', 'n'), edge('n', 'e')] });
    assert.strictEqual(ok.nodes.length, 3);
    assert.deepStrictEqual(ok.nodes[0].config, { event: { enabled: false, goal: '' } }, 'start: event link off by default');
    const legacy = types.parseGraph({ nodes: [node('s', 'start', { list: { enabled: true }, schedule: { enabled: true }, incomingCall: { enabled: true } }), node('n', 'notify', { message: 'x' })], edges: [edge('s', 'n', 'answered')] });
    assert.deepStrictEqual(Object.keys(legacy.nodes[0].config), ['event'], 'settings of the removed page are dropped');
    assert.strictEqual(legacy.edges[0].branch, 'answered', 'start branches on the call outcome');
    const rules = types.parseRules({});
    assert.deepStrictEqual([rules.timezone, rules.callWindow.start, rules.callWindow.end], ['Asia/Kolkata', '09:00', '21:00']);
    assert.throws(() => types.parseRules({ maxCallsPerPersonPerDay: 9 }), 'more than 3 calls a day is refused');
  });

  await test('Growth plan and above; one set per agent (saving again updates it); at most 5 agents switched on', async () => {
    const startup = await newUser('developer');
    const sa = await newAgent(startup);
    const g = { nodes: [node('s', 'start'), node('n', 'notify', { message: 'x' })], edges: [edge('s', 'n')] };
    await assert.rejects(svc.saveFollowUps(startup, sa.id, { graph: g }), (e) => e.code === 'PLAN_REQUIRED', 'Startup plan refused');
    assert.strictEqual((await svc.getFollowUps(startup, sa.id)).allowed, false);
    const growth = await newUser('professional'); // the Growth plan
    const ga = await newAgent(growth);
    assert.strictEqual((await svc.getFollowUps(growth, ga.id)).allowed, true);
    const a = await svc.saveFollowUps(growth, ga.id, { name: 'One', graph: g });
    const b = await svc.saveFollowUps(growth, ga.id, { name: 'Two', graph: g });
    assert.strictEqual(a.id, b.id);
    assert.strictEqual(b.version, a.version + 1);
    assert.strictEqual(b.agentId, ga.id);
    const gb = await newAgent(growth);
    const c = await svc.saveFollowUps(growth, gb.id, { graph: g });
    assert.notStrictEqual(c.id, a.id, 'each agent has its own follow-ups');
    assert.strictEqual(await prisma.workflow.count({ where: { userId: growth } }), 2);
    const access = await svc.builderAccess(growth);
    assert.deepStrictEqual([access.followUps, access.assistant, access.maxActiveFollowUps], [true, false, 5], 'Growth: follow-ups yes, assistant no');
    assert.strictEqual((await svc.builderAccess(await newUser())).assistant, true, 'Enterprise gets the assistant');
    const expired = await newUser('enterprise', { planExpiresAt: new Date(Date.now() - 1000) });
    const ea = await newAgent(expired);
    await assert.rejects(svc.saveFollowUps(expired, ea.id, { graph: g }), (e) => e.code === 'PLAN_REQUIRED', 'an expired plan is refused');
    const other = await newUser();
    await assert.rejects(svc.saveFollowUps(other, ga.id, { graph: g }), (e) => e.code === 'AGENT_NOT_FOUND', "another account's agent");
    await assert.rejects(svc.getFollowUps(other, ga.id), (e) => e.code === 'AGENT_NOT_FOUND');
    // Five agents on; the sixth is refused until one is switched off.
    const ent = await newUser();
    const agents = [];
    for (let i = 0; i < 6; i++) { const ag = await newAgent(ent, `A${i}`); agents.push(ag); await svc.saveFollowUps(ent, ag.id, { graph: g }); }
    for (let i = 0; i < 5; i++) await svc.setFollowUpsStatus(ent, agents[i].id, 'active');
    await assert.rejects(svc.setFollowUpsStatus(ent, agents[5].id, 'active'), (e) => e.code === 'FOLLOW_UPS_LIMIT');
    assert.strictEqual((await svc.setFollowUpsStatus(ent, agents[0].id, 'active')).status, 'active', 'switching an agent on again is not a sixth');
    assert.strictEqual((await svc.getFollowUps(ent, agents[5].id)).activeElsewhere, 5);
    await svc.setFollowUpsStatus(ent, agents[0].id, 'paused');
    assert.strictEqual((await svc.setFollowUpsStatus(ent, agents[5].id, 'active')).status, 'active');
  });

  await test("a step may not use another account's agent or app connection", async () => {
    const mine = await newUser();
    const other = await newUser();
    const theirAgent = await newAgent(other);
    const myAgent = await newAgent(mine);
    await assert.rejects(
      svc.saveFollowUps(mine, myAgent.id, { graph: { nodes: [node('s', 'start'), node('c', 'call', { agentId: theirAgent.id })], edges: [edge('s', 'c')] } }),
      (e) => e.code === 'INVALID_FOLLOW_UPS' && /not in this account/.test(e.message),
    );
    const theirConn = await conns.saveConnection(other, { kind: 'razorpay', label: 'Theirs', config: { keyId: 'rzp_test_abcdefgh' }, secret: 'secret_value_1234' });
    await assert.rejects(
      svc.saveFollowUps(mine, myAgent.id, { graph: { nodes: [node('s', 'start'), node('p', 'payment_link', { connectionId: theirConn.id, amount: '100', description: 'x' })], edges: [edge('s', 'p')] } }),
      (e) => e.code === 'INVALID_FOLLOW_UPS',
    );
  });

  await test('app keys are stored encrypted, never returned, and only the owner can use or delete them', async () => {
    const u = await newUser();
    const other = await newUser();
    const c = await conns.saveConnection(u, { kind: 'razorpay', label: 'Collections', config: { keyId: 'rzp_test_abcdefgh' }, secret: 'my-razorpay-secret-9876' });
    const row = await prisma.workflowConnection.findUnique({ where: { id: c.id } });
    assert.ok(!row.secretEnc.includes('my-razorpay-secret'), 'encrypted at rest');
    assert.ok(!JSON.stringify(await conns.listConnections(u)).includes('my-razorpay-secret'), 'never returned');
    assert.strictEqual(c.secretLast4, '9876');
    assert.strictEqual((await conns.loadConnection(u, c.id, 'razorpay')).secret, 'my-razorpay-secret-9876');
    await assert.rejects(conns.loadConnection(other, c.id, 'razorpay'));
    assert.strictEqual(await conns.deleteConnection(other, c.id), false);
    assert.strictEqual((await conns.listConnections(other)).length, 0);
    await assert.rejects(conns.saveConnection(u, { kind: 'razorpay', label: 'Bad', config: { keyId: 'not-a-key' }, secret: 'x1234' }));
    await assert.rejects(conns.saveConnection(u, { kind: 'http', label: 'Inside', config: { baseUrl: 'http://127.0.0.1:8080' }, secret: 'k1234' }), 'private address refused');
  });

  await test('a run follows a rule decision, notifies the team and finishes; the log records each step', async () => {
    const u = await newUser();
    await activeWorkflow(u, {
      nodes: [node('s', 'start'), node('d', 'decide', { mode: 'rule', variable: 'tier', op: 'eq', value: 'gold' }), node('n', 'notify', { message: 'Gold lead {{name}}' }), node('e', 'end', { outcome: 'not_gold' })],
      edges: [edge('s', 'd'), edge('d', 'n', 'yes'), edge('d', 'e', 'no')],
    });
    const run = await listRun(u, { phone: '9812345601', name: 'Asha', vars: { tier: 'gold' } });
    assert.strictEqual(run.phone, '+919812345601');
    let r = run;
    for (let i = 0; i < 4 && r.status !== 'done'; i++) { await makeDue(r.id, WED_NOON); r = await step(r.id, WED_NOON); }
    assert.strictEqual(r.status, 'done');
    const notes = await prisma.systemAlert.findMany({ where: { userId: u } });
    assert.ok(notes.some((x) => /Gold lead Asha/.test(x.message)), 'team notified with the person\'s data');
    const events = await eventsOf(u);
    assert.ok(events.some((e) => /Checked tier: yes/.test(e.message)));
    const run2 = await listRun(u, { phone: '9812345602', name: 'Ravi', vars: { tier: 'silver' } });
    r = run2;
    for (let i = 0; i < 4 && r.status !== 'done'; i++) { await makeDue(r.id, WED_NOON); r = await step(r.id, WED_NOON); }
    assert.strictEqual(r.status, 'done');
    assert.strictEqual(r.outcome.length > 0, true);
  });

  await test('parallel links start their own run for the same person', async () => {
    const u = await newUser();
    await activeWorkflow(u, {
      nodes: [node('s', 'start'), node('a', 'notify', { message: 'A' }), node('b', 'notify', { message: 'B' })],
      edges: [edge('s', 'a'), edge('s', 'b')],
    });
    const run = await listRun(u, { phone: '9812345603' });
    await step(run.id, WED_NOON);
    const runs = await prisma.workflowRun.findMany({ where: { userId: u } });
    assert.strictEqual(runs.length, 2);
    const child = runs.find((x) => x.parentRunId === run.id);
    assert.ok(child, 'child run');
    assert.deepStrictEqual([runs.find((x) => x.id === run.id).nodeId, child.nodeId].sort(), ['a', 'b']);
    assert.strictEqual(child.contactKey, run.contactKey);
  });

  await test('a timed wait holds the run until the time has passed', async () => {
    const u = await newUser();
    await activeWorkflow(u, { nodes: [node('s', 'start'), node('w', 'wait', { mode: 'duration', minutes: 60 }), node('n', 'notify', { message: 'after' })], edges: [edge('s', 'w'), edge('w', 'n', 'done')] });
    const run = await listRun(u, { phone: '9812345604' });
    await step(run.id, WED_NOON);
    let r = await step(run.id, WED_NOON);
    assert.strictEqual(r.status, 'waiting');
    assert.strictEqual(r.nextRunAt.getTime(), WED_NOON.getTime() + 60 * 60_000);
    r = await step(run.id, new Date(WED_NOON.getTime() + 30 * 60_000));
    assert.strictEqual(r.nodeId, 'w', 'still waiting after 30 minutes');
    r = await step(run.id, new Date(WED_NOON.getTime() + 61 * 60_000));
    assert.strictEqual(r.nodeId, 'n');
  });

  await test('opt-out skips the call (no call placed) and takes the not-answered branch', async () => {
    const u = await newUser();
    const agent = await newAgent(u);
    await activeWorkflow(u, {
      nodes: [node('s', 'start'), node('c', 'call', { agentId: agent.id, goal: 'Remind' }), node('n', 'notify', { message: 'no answer' })],
      edges: [edge('s', 'c'), edge('c', 'n', 'not_answered')],
    });
    await svc.addOptOut(u, { channel: 'call', address: '9812345605' });
    const run = await listRun(u, { phone: '9812345605' });
    await step(run.id, WED_NOON);
    const r = await step(run.id, WED_NOON);
    assert.strictEqual(r.nodeId, 'n');
    assert.strictEqual(await prisma.call.count({ where: { userId: u } }), 0);
    assert.ok((await eventsOf(u)).some((e) => e.kind === 'optout'));
  });

  await test('calls wait for calling hours (Sunday → Monday 09:00 IST) and for the daily cap', async () => {
    const u = await newUser();
    const agent = await newAgent(u);
    await activeWorkflow(u, { nodes: [node('s', 'start'), node('c', 'call', { agentId: agent.id })], edges: [edge('s', 'c')] });
    const run = await listRun(u, { phone: '9812345606' });
    await step(run.id, SUN_NOON);
    let r = await step(run.id, SUN_NOON);
    assert.strictEqual(r.status, 'waiting');
    assert.strictEqual(r.nextRunAt.toISOString(), MON_9AM.toISOString());
    const w = await prisma.workflow.findFirst({ where: { userId: u } });
    for (let i = 0; i < 2; i++) {
      await prisma.workflowEvent.create({ data: { userId: u, workflowId: w.id, runId: run.id, contactKey: run.contactKey, kind: 'step', status: 'ok', channel: 'call', message: 'earlier call', createdAt: new Date(WED_NOON.getTime() - (i + 1) * 3600_000) } });
    }
    r = await step(run.id, WED_NOON);
    assert.strictEqual(r.status, 'waiting');
    assert.strictEqual(r.nextRunAt.toISOString(), '2027-01-07T03:30:00.000Z', 'moved to the next morning');
    assert.strictEqual(await prisma.call.count({ where: { userId: u } }), 0, 'nobody dialled');
  });

  await test('a restart between "placing" and "placed" adopts the call instead of dialling again', async () => {
    const u = await newUser();
    const agent = await newAgent(u);
    await activeWorkflow(u, { nodes: [node('s', 'start'), node('c', 'call', { agentId: agent.id })], edges: [edge('s', 'c')] });
    const run = await listRun(u, { phone: '9812345607' });
    const at = Date.now();
    await prisma.workflowRun.update({ where: { id: run.id }, data: { nodeId: 'c', waitFor: { type: 'call_placing', nodeId: 'c', at } } });
    const call = await prisma.call.create({ data: { userId: u, agentId: agent.id, recipientPhoneNumber: '+919812345607', status: 'queued' } });
    const r = await step(run.id, WED_NOON);
    assert.strictEqual(r.waitFor.type, 'call');
    assert.strictEqual(r.waitFor.callId, call.id);
    assert.strictEqual(await prisma.call.count({ where: { userId: u } }), 1);
  });

  await test('payment link: amount from the data, idempotent reference, existing link reused after a retry', async () => {
    const u = await newUser();
    const c = await conns.saveConnection(u, { kind: 'razorpay', label: 'Collect', config: { keyId: 'rzp_test_abcdefgh' }, secret: 'rzp-secret-0000' });
    await activeWorkflow(u, {
      nodes: [node('s', 'start'), node('p', 'payment_link', { connectionId: c.id, amount: '{{amount_due}}', description: 'EMI for {{loan_id}}' }), node('n', 'notify', { message: 'Link {{payment_link_url}}' })],
      edges: [edge('s', 'p'), edge('p', 'n')],
    });
    const run = await listRun(u, { phone: '9812345608', name: 'Meena', vars: { amount_due: '1,250.50', loan_id: 'L-77' } });
    const seen = [];
    const realFetch = global.fetch;
    global.fetch = async (url, init = {}) => {
      seen.push({ url: String(url), init });
      if (init.method === 'POST') return new Response(JSON.stringify({ error: { description: 'reference_id already exists' } }), { status: 400 });
      return new Response(JSON.stringify({ payment_links: [{ id: 'plink_Abc123', short_url: 'https://rzp.io/i/abc' }] }), { status: 200 });
    };
    try {
      await step(run.id, WED_NOON);
      const r = await step(run.id, WED_NOON);
      assert.strictEqual(r.nodeId, 'n');
      assert.strictEqual(r.vars.payment_link_url, 'https://rzp.io/i/abc');
      assert.strictEqual(r.vars.payment_amount, '1250.50');
    } finally { global.fetch = realFetch; }
    const body = JSON.parse(seen[0].init.body);
    assert.strictEqual(body.amount, 125050);
    assert.strictEqual(body.reference_id, conns.paymentReference(run.id, 'p'));
    assert.ok(body.reference_id.length <= 40);
    assert.match(seen[1].url, /reference_id=/);
    assert.ok(seen.every((s) => s.url.startsWith('https://api.razorpay.com/')));
  });

  await test('after the call: every call of the agent starts once, never calls the follow-ups placed, failed calls or calls before switching on', async () => {
    const u = await newUser();
    const agent = await newAgent(u, 'Sales');
    const otherAgent = await newAgent(u, 'Support');
    const before = await prisma.call.create({ data: { userId: u, agentId: agent.id, recipientPhoneNumber: '+919812345650', status: 'completed', durationSeconds: 30, createdAt: new Date(Date.now() - 3600_000) } });
    await activeWorkflow(u, {
      nodes: [node('s', 'start'), node('yes', 'notify', { message: 'Answered {{name}} owes {{amount_due}}: {{call.summary}}' }), node('no', 'notify', { message: 'Missed {{phone}}' })],
      edges: [edge('s', 'yes', 'answered'), edge('s', 'no', 'not_answered')],
    }, {}, agent.id);
    const inbound = await prisma.call.create({ data: { userId: u, agentId: agent.id, recipientPhoneNumber: '+918000000001', fromPhoneNumber: '+919812345651', callDirection: 'inbound', status: 'completed', durationSeconds: 42 } });
    const batch = await prisma.call.create({ data: { userId: u, agentId: agent.id, recipientPhoneNumber: '+919812345652', callDirection: 'outbound', status: 'no_answer', userData: JSON.stringify({ name: 'Kiran', amount_due: '900' }) } });
    await prisma.call.create({ data: { userId: u, agentId: agent.id, recipientPhoneNumber: '+919812345653', status: 'failed' } });
    await prisma.call.create({ data: { userId: u, agentId: agent.id, recipientPhoneNumber: '+919812345654', status: 'completed', durationSeconds: 20, userData: JSON.stringify({ workflow_run_id: 'r1' }) } });
    await prisma.call.create({ data: { userId: u, agentId: otherAgent.id, recipientPhoneNumber: '+919812345655', status: 'completed', durationSeconds: 20 } });
    const now = new Date();
    assert.strictEqual(await scanFor(u, now), 2, 'the inbound and the Batch call');
    assert.strictEqual(await scanFor(u, now), 0, 'a repeated scan starts nothing new');
    const runs = await prisma.workflowRun.findMany({ where: { userId: u } });
    assert.deepStrictEqual(runs.map((r) => r.phone).sort(), ['+919812345651', '+919812345652']);
    assert.ok(runs.every((r) => r.triggerType === 'after_call' && r.waitFor.type === 'call'));
    assert.ok(!runs.some((r) => r.waitFor.callId === before.id), 'calls before switching on are not followed up');
    const inRun = runs.find((r) => r.phone === '+919812345651');
    let r = await step(inRun.id, now);
    assert.strictEqual(r.status, 'waiting', 'waits for the post-call analysis');
    r = await step(inRun.id, new Date(now.getTime() + 21 * 60_000));
    assert.strictEqual(r.nodeId, 'yes', 'answered call takes "answered"');
    assert.strictEqual(r.vars.call.id, inbound.id);
    const outRun = runs.find((r) => r.phone === '+919812345652');
    assert.strictEqual(outRun.name, 'Kiran');
    assert.strictEqual(outRun.vars.amount_due, '900', "the Batch row's details come along");
    r = await step(outRun.id, now);
    assert.strictEqual(r.nodeId, 'no', 'unanswered call takes "not answered"');
    assert.strictEqual(r.vars.call.id, batch.id);
    // A person already in these follow-ups who calls again is not started a second time.
    await prisma.call.create({ data: { userId: u, agentId: agent.id, recipientPhoneNumber: '+918000000001', fromPhoneNumber: '+919812345652', callDirection: 'inbound', status: 'completed', durationSeconds: 10 } });
    assert.strictEqual(await scanFor(u, now), 0);
    // Switched off: no new runs.
    await svc.setFollowUpsStatus(u, agent.id, 'paused');
    await prisma.call.create({ data: { userId: u, agentId: agent.id, recipientPhoneNumber: '+919812345656', status: 'completed', durationSeconds: 15 } });
    assert.strictEqual(await scanFor(u, now), 0);
  });

  await test('after the call, busy agent: calls beyond the first 200 of the day still start; a skipped call is recorded once and never starts a late run', async () => {
    const u = await newUser();
    const agent = await newAgent(u, 'Campaign');
    await activeWorkflow(u, { nodes: [node('s', 'start'), node('n', 'notify', { message: 'Hi {{phone}}' })], edges: [edge('s', 'n', 'answered')] }, {}, agent.id);
    // 205 calls of a Batch campaign in one day, oldest first.
    const t0 = Date.now() - 3 * 3600_000;
    for (let i = 0; i < 205; i++) {
      await prisma.call.create({ data: { userId: u, agentId: agent.id, recipientPhoneNumber: `+9198700${String(10000 + i)}`, status: 'completed', durationSeconds: 20, createdAt: new Date(t0 + i * 1000) } });
    }
    await prisma.workflow.updateMany({ where: { userId: u }, data: { activatedAt: new Date(t0 - 60_000) } });
    const now = new Date();
    assert.strictEqual(await scanFor(u, now), 200, 'the first scan takes 200');
    assert.strictEqual(await scanFor(u, now), 5, 'the next scan takes the 5 newest (they used to wait behind the old ones)');
    assert.strictEqual(await scanFor(u, now), 0);
    assert.strictEqual(await prisma.workflowRun.count({ where: { userId: u, triggerType: 'after_call', status: 'pending' } }), 205);

    // A person already in these follow-ups calls again: recorded once as not started, with the reason.
    const busyPhone = '+919870010000';
    const again = await prisma.call.create({ data: { userId: u, agentId: agent.id, recipientPhoneNumber: '+918000000009', fromPhoneNumber: busyPhone, callDirection: 'inbound', status: 'completed', durationSeconds: 9 } });
    assert.strictEqual(await scanFor(u, now), 0);
    const skipped = await prisma.workflowRun.findFirst({ where: { userId: u, dedupeKey: `after_call:${again.id}` } });
    assert.ok(skipped, 'the skipped call is recorded');
    assert.strictEqual(skipped.status, 'stopped');
    assert.strictEqual(skipped.outcome, 'not_started');
    assert.match(skipped.lastError, /already in these follow-ups/);
    assert.ok(await prisma.workflowEvent.findFirst({ where: { userId: u, status: 'skipped', message: { contains: 'already in these follow-ups' } } }), 'the reason is in the log');
    // The first run ends; the old skipped call must not start a run hours later.
    const first = await prisma.workflowRun.findFirst({ where: { userId: u, phone: busyPhone, status: 'pending' } });
    assert.strictEqual(await svc.stopRun(u, first.id), true);
    assert.strictEqual(await scanFor(u, new Date(now.getTime() + 3600_000)), 0, 'no late run for the call skipped earlier');
    assert.strictEqual(await prisma.workflowRun.count({ where: { userId: u, phone: busyPhone, status: 'pending' } }), 0);

    // A call with no usable number is recorded once too (it is not re-read every minute).
    const anon = await prisma.call.create({ data: { userId: u, agentId: agent.id, recipientPhoneNumber: '+918000000009', fromPhoneNumber: null, callDirection: 'inbound', status: 'completed', durationSeconds: 5 } });
    assert.strictEqual(await scanFor(u, now), 0);
    const anonRow = await prisma.workflowRun.findFirst({ where: { userId: u, dedupeKey: `after_call:${anon.id}` } });
    assert.ok(anonRow && anonRow.outcome === 'not_started' && anonRow.contactKey === `call:${anon.id}`);
    // Tidy up: the 200+ runs started here would otherwise fill the claim batches of later tests.
    await prisma.workflowRun.updateMany({ where: { userId: u, status: 'pending' }, data: { status: 'stopped', outcome: 'test_cleanup' } });
    await svc.setFollowUpsStatus(u, agent.id, 'paused');
  });

  await test('switching on: two agents switched on at the same moment never pass the limit of 5', async () => {
    const u = await newUser();
    const graph = { nodes: [node('s', 'start'), node('n', 'notify', { message: 'x' })], edges: [edge('s', 'n', 'answered')] };
    for (let i = 0; i < 4; i++) await activeWorkflow(u, graph);
    const a = await newAgent(u, 'Sixth A');
    const b = await newAgent(u, 'Sixth B');
    await svc.saveFollowUps(u, a.id, { graph });
    await svc.saveFollowUps(u, b.id, { graph });
    const results = await Promise.allSettled([svc.setFollowUpsStatus(u, a.id, 'active'), svc.setFollowUpsStatus(u, b.id, 'active')]);
    assert.strictEqual(results.filter((r) => r.status === 'fulfilled').length, 1, 'only one of them is switched on');
    const refused = results.find((r) => r.status === 'rejected');
    assert.strictEqual(refused.reason.code, 'FOLLOW_UPS_LIMIT');
    assert.strictEqual(await prisma.workflow.count({ where: { userId: u, status: 'active' } }), 5);
  });

  await test('a call placed by the follow-ups is marked, so it never starts follow-ups of its own', async () => {
    const u = await newUser();
    const agent = await newAgent(u);
    await activeWorkflow(u, { nodes: [node('s', 'start'), node('c', 'call', { agentId: agent.id, goal: 'Follow up' })], edges: [edge('s', 'c')] }, {}, agent.id);
    const run = await listRun(u, { phone: '9812345657' });
    await step(run.id, WED_NOON);
    const r = await withCallPlacing(() => step(run.id, WED_NOON));
    assert.strictEqual(r.waitFor?.type, 'call', JSON.stringify({ status: r.status, err: r.lastError }));
    const call = await prisma.call.findFirst({ where: { userId: u } });
    assert.strictEqual(JSON.parse(call.userData).workflow_run_id, run.id);
    assert.strictEqual(await scanFor(u, new Date()), 0, 'no loop');
    const { contactDetailsBlock } = require('../dist/utils/systemInstructionBuilder');
    assert.ok(!contactDetailsBlock(call.userData).includes(run.id), 'the marker is never read to the agent');
  });

  await test('event link: needs the secret, follow-ups on and the link enabled; the agent calls first, within calling hours; a repeated reference starts once', async () => {
    const u = await newUser();
    const agent = await newAgent(u);
    const g = { nodes: [node('s', 'start', { event: { enabled: true, goal: 'Welcome {{name}} and book a demo' } }), node('yes', 'notify', { message: 'Talked to {{name}}' }), node('no', 'notify', { message: 'Missed {{name}}' })], edges: [edge('s', 'yes', 'answered'), edge('s', 'no', 'not_answered')] };
    await svc.saveFollowUps(u, agent.id, { graph: g });
    const { token } = await svc.rotateHookToken(u, agent.id);
    assert.match(token, /^wfh_/);
    const row = await prisma.workflow.findUnique({ where: { userId_agentId: { userId: u, agentId: agent.id } } });
    assert.ok(row.hookTokenHash && !row.hookTokenHash.includes(token), 'only a hash is stored');
    assert.deepStrictEqual(await svc.handleHook('wfh_' + 'x'.repeat(32), { phone: '9812345612' }), { ok: false, reason: 'unauthorized' });
    assert.strictEqual((await svc.handleHook(token, { phone: '9812345612' })).ok, false, 'switched off');
    await svc.setFollowUpsStatus(u, agent.id, 'active');
    const first = await svc.handleHook(token, { phone: '9812345612', name: 'Neha', dedupeKey: 'order-1' });
    assert.strictEqual(first.ok, true);
    // Sunday: the first call waits for calling hours like any call.
    let r = await step(first.runId, SUN_NOON);
    assert.strictEqual(r.status, 'waiting');
    assert.strictEqual(r.nextRunAt.toISOString(), MON_9AM.toISOString());
    assert.strictEqual(await prisma.call.count({ where: { userId: u } }), 0, 'nobody dialled on Sunday');
    r = await withCallPlacing(() => step(first.runId, WED_NOON));
    assert.strictEqual(r.waitFor?.type, 'call', JSON.stringify({ status: r.status, err: r.lastError }));
    const call = await prisma.call.findFirst({ where: { userId: u } });
    assert.strictEqual(call.agentId, agent.id, 'the agent of these follow-ups calls');
    assert.strictEqual(JSON.parse(call.userData).workflow_goal, 'Welcome Neha and book a demo');
    await prisma.call.update({ where: { id: call.id }, data: { status: 'no_answer' } });
    r = await step(first.runId, new Date(WED_NOON.getTime() + 60_000));
    assert.strictEqual(r.nodeId, 'no', 'then on from Start with the call outcome');
    await prisma.workflowRun.update({ where: { id: first.runId }, data: { status: 'done' } });
    assert.strictEqual((await svc.handleHook(token, { phone: '9812345612', dedupeKey: 'order-1' })).ok, false, 'same reference');
    const { token: newToken } = await svc.rotateHookToken(u, agent.id);
    assert.deepStrictEqual(await svc.handleHook(token, { phone: '9812345613' }), { ok: false, reason: 'unauthorized' }, 'old secret stops working');
    assert.strictEqual((await svc.handleHook(newToken, { phone: '9812345613' })).ok, true);
    const off = await newUser();
    const offAgent = await newAgent(off);
    await svc.saveFollowUps(off, offAgent.id, { graph: { nodes: [node('s', 'start'), node('w', 'wait', { minutes: 60 })], edges: [edge('s', 'w')] } });
    await svc.setFollowUpsStatus(off, offAgent.id, 'active');
    const { token: t2 } = await svc.rotateHookToken(off, offAgent.id);
    assert.strictEqual((await svc.handleHook(t2, { phone: '9812345614' })).ok, false, 'event link not enabled in Start');
  });

  await test('email unsubscribe link is signed per account and address', async () => {
    const u = await newUser();
    const sig = engine.unsubscribeSignature(u, 'Person@Example.com');
    assert.strictEqual(await svc.unsubscribe(u, 'person@example.com', sig.replace(/^./, (c) => (c === 'a' ? 'b' : 'a'))), false, 'tampered');
    assert.strictEqual(await svc.unsubscribe(crypto.randomUUID(), 'person@example.com', sig), false, 'other account');
    assert.strictEqual(await svc.unsubscribe(u, 'person@example.com', sig), true);
    assert.strictEqual(await engine.isOptedOut(u, { phone: null, email: 'person@example.com' }, 'email'), true);
    assert.strictEqual(await engine.isOptedOut(u, { phone: null, email: 'other@example.com' }, 'email'), false);
  });

  await test('a lapsed plan pauses the follow-ups; switching on needs the plan again', async () => {
    const u = await newUser();
    await activeWorkflow(u, { nodes: [node('s', 'start'), node('w', 'wait', { minutes: 60 })], edges: [edge('s', 'w')] });
    const w = await prisma.workflow.findFirst({ where: { userId: u } });
    await prisma.user.update({ where: { id: u }, data: { planExpiresAt: new Date(Date.now() - 1000) } });
    await engine.pauseWorkflowsWithoutPlan(new Date());
    assert.strictEqual((await prisma.workflow.findUnique({ where: { id: w.id } })).status, 'paused');
    await assert.rejects(svc.setFollowUpsStatus(u, w.agentId, 'active'), (e) => e.code === 'PLAN_REQUIRED');
  });

  await test('claiming: two workers never get the same run; test runs move while switched off, other runs do not; rows of the removed page never run', async () => {
    const u = await newUser();
    const agent = await newAgent(u);
    await svc.saveFollowUps(u, agent.id, { graph: { nodes: [node('s', 'start'), node('w', 'wait', { minutes: 60 })], edges: [edge('s', 'w')] } });
    const t = await svc.testRun(u, agent.id, { phone: '9812345618' });
    assert.strictEqual(t.ok, true);
    const w = await prisma.workflow.findUnique({ where: { userId_agentId: { userId: u, agentId: agent.id } } });
    assert.strictEqual(w.status, 'draft', 'a test does not switch the follow-ups on');
    const offRun = await prisma.workflowRun.create({ data: { workflowId: w.id, userId: u, contactKey: '+919812345619', phone: '+919812345619', status: 'pending', nextRunAt: new Date(), triggerType: 'after_call' } });
    // A row from the removed Workflows page: no agent, even if it was left on.
    const legacy = await prisma.workflow.create({ data: { userId: u, name: 'Old page', status: 'active', graph: { nodes: [node('s', 'start'), node('w', 'wait', { minutes: 60 })], edges: [edge('s', 'w')] } } });
    const legacyRun = await prisma.workflowRun.create({ data: { workflowId: legacy.id, userId: u, contactKey: '+919812345620', phone: '+919812345620', status: 'pending', nextRunAt: new Date(), triggerType: 'test' } });
    const claimAt = new Date(Date.now() + 1000);
    const [a, b] = await Promise.all([engine.claimDueRuns('worker_a', claimAt, 500), engine.claimDueRuns('worker_b', claimAt, 500)]);
    const both = a.filter((id) => b.includes(id));
    assert.strictEqual(both.length, 0, 'no run claimed twice');
    const all = [...a, ...b];
    assert.ok(all.includes(t.runId), 'test run claimed while off');
    assert.ok(!all.includes(offRun.id), 'a run of switched-off follow-ups waits');
    assert.ok(!all.includes(legacyRun.id), 'a run of the removed page never runs');
    await prisma.workflowRun.updateMany({ where: { lockedBy: { in: ['worker_a', 'worker_b'] } }, data: { lockedBy: null, lockedAt: null } });
    // The deploy step (and the migration) stop those rows for good.
    const { COMPANION_DATA } = require('./deploy_schema_sync.js');
    const steps = COMPANION_DATA.filter((c) => c.table === 'workflows' && c.column === 'agent_id');
    assert.strictEqual(steps.length, 3);
    for (const s of steps.slice(1)) await prisma.$executeRawUnsafe(s.sql);
    assert.strictEqual((await prisma.workflow.findUnique({ where: { id: legacy.id } })).status, 'paused');
    const lr = await prisma.workflowRun.findUnique({ where: { id: legacyRun.id } });
    assert.deepStrictEqual([lr.status, lr.outcome], ['stopped', 'moved_to_flow_builder']);
    assert.strictEqual((await prisma.workflowRun.findUnique({ where: { id: t.runId } })).status, 'pending', 'runs of agent follow-ups untouched');
    const ix = await prisma.$queryRawUnsafe(`SELECT indexname FROM pg_indexes WHERE tablename = 'workflows'`);
    const names = ix.map((x) => x.indexname);
    assert.ok(names.includes('workflows_user_id_agent_id_key') && !names.includes('workflows_user_id_key'), names.join(','));
  });

  await test('test run: the business picks answered or not answered; no call is placed; it runs while switched off', async () => {
    const u = await newUser();
    const agent = await newAgent(u);
    await svc.saveFollowUps(u, agent.id, { graph: { nodes: [node('s', 'start'), node('yes', 'notify', { message: 'yes {{call.summary}}' }), node('no', 'notify', { message: 'no' })], edges: [edge('s', 'yes', 'answered'), edge('s', 'no', 'not_answered')] } });
    const a = await svc.testRun(u, agent.id, { phone: '9812345621', outcome: 'answered' });
    const n = await svc.testRun(u, agent.id, { phone: '9812345621', outcome: 'not_answered' });
    let r = await step(a.runId, WED_NOON);
    assert.strictEqual(r.nodeId, 'yes');
    assert.strictEqual(r.vars.call.summary, 'Test run: no call was made.');
    r = await step(n.runId, WED_NOON);
    assert.strictEqual(r.nodeId, 'no');
    assert.strictEqual(await prisma.call.count({ where: { userId: u } }), 0);
    const growthOff = await newUser('developer');
    const ga = await newAgent(growthOff);
    await assert.rejects(svc.testRun(growthOff, ga.id, { phone: '9812345622' }), (e) => e.code === 'PLAN_REQUIRED');
  });

  await test('tenant scope: runs, log and stop only see the account\'s own runs', async () => {
    const u = await newUser();
    const other = await newUser();
    await activeWorkflow(u, { nodes: [node('s', 'start'), node('w', 'wait', { minutes: 60 })], edges: [edge('s', 'w')] });
    const run = await listRun(u, { phone: '9812345620' });
    const w = await prisma.workflow.findFirst({ where: { userId: u } });
    assert.strictEqual((await svc.listRuns(u, { agentId: w.agentId })).length, 1);
    assert.ok((await svc.listEvents(u, { agentId: w.agentId })).length >= 1);
    await assert.rejects(svc.listRuns(other, { agentId: w.agentId }), (e) => e.code === 'AGENT_NOT_FOUND');
    await assert.rejects(svc.listEvents(other, { agentId: w.agentId }), (e) => e.code === 'AGENT_NOT_FOUND');
    const otherAgent = await newAgent(other);
    assert.strictEqual((await svc.listRuns(other, { agentId: otherAgent.id })).length, 0);
    assert.strictEqual(await svc.stopRun(other, run.id), false);
    assert.strictEqual(await svc.stopRun(u, run.id), true);
    assert.strictEqual((await prisma.workflowRun.findUnique({ where: { id: run.id } })).status, 'stopped');
    assert.strictEqual(await svc.deleteFollowUps(other, otherAgent.id), false);
    assert.strictEqual(await svc.deleteFollowUps(u, w.agentId), true);
    assert.strictEqual(await prisma.workflowRun.count({ where: { userId: u } }), 0, 'runs deleted with the follow-ups');
    // Deleting the agent deletes its follow-ups too.
    const w2 = await activeWorkflow(u, { nodes: [node('s', 'start'), node('w', 'wait', { minutes: 60 })], edges: [edge('s', 'w')] });
    await prisma.agent.delete({ where: { id: w2.agentId } });
    assert.strictEqual(await prisma.workflow.count({ where: { id: w2.id } }), 0);
  });

  await test('public routes: the event URL refuses a missing secret; opening the unsubscribe link changes nothing until the button', async () => {
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: true }));
    app.use('/api/v2/workflows', require('../dist/routes/workflows').default);
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}/api/v2/workflows`;
    try {
      const hook = await fetch(`${base}/hook`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: '9812345621' }) });
      assert.strictEqual(hook.status, 401);
      for (const [method, path] of [['GET', '/access'], ['GET', '/agents/x'], ['PUT', '/agents/x'], ['POST', '/assistant'], ['POST', '/agents/x/test']]) {
        const res = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
        assert.strictEqual(res.status, 401, `${method} ${path} needs a signed-in user`);
      }
      const u = await newUser();
      const e = 'reader@example.com';
      const q = `?u=${u}&e=${encodeURIComponent(e)}&s=${engine.unsubscribeSignature(u, e)}`;
      const page = await fetch(`${base}/unsubscribe${q}`);
      assert.strictEqual(page.status, 200);
      assert.match(await page.text(), /<form method="post"/);
      assert.strictEqual(await prisma.workflowOptOut.count({ where: { userId: u } }), 0, 'GET changed nothing');
      const done = await fetch(`${base}/unsubscribe${q}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
      assert.strictEqual(done.status, 200);
      assert.strictEqual(await prisma.workflowOptOut.count({ where: { userId: u, channel: 'email', address: e } }), 1);
      const bad = await fetch(`${base}/unsubscribe?u=${u}&e=${encodeURIComponent(e)}&s=${'0'.repeat(32)}`, { method: 'POST' });
      assert.strictEqual(bad.status, 400);
      const xss = await fetch(`${base}/unsubscribe?u=x&e=${encodeURIComponent('<script>alert(1)</script>')}&s=y`);
      assert.ok(!(await xss.text()).includes('<script>alert'), 'address is escaped');
      // A broken or edited link (no details, wrong signature, odd characters) says so; it never shows
      // a blank "Stop these emails?" form, and odd characters never cause a server error.
      for (const qs of ['', `?u=${u}&e=${encodeURIComponent(e)}&s=${'0'.repeat(32)}`, `?u=${u}&e=${encodeURIComponent(e)}&s=${'é'.repeat(32)}`]) {
        const r = await fetch(`${base}/unsubscribe${qs}`);
        assert.strictEqual(r.status, 400, `GET ${qs || '(no details)'}`);
        const t = await r.text();
        assert.match(t, /This link is not valid/);
        assert.ok(!t.includes('<form'), 'no unsubscribe button on a bad link');
        const p2 = await fetch(`${base}/unsubscribe${qs}`, { method: 'POST' });
        assert.strictEqual(p2.status, 400, `POST ${qs || '(no details)'}`);
      }
      assert.strictEqual(await prisma.workflowOptOut.count({ where: { userId: u } }), 1, 'bad links changed nothing');
    } finally { server.close(); }
  });

  await test('templates (real estate, collections, HR) start after the call and become valid follow-ups once the apps are chosen', async () => {
    const gen = require('../dist/workflows/generator');
    const u = await newUser();
    const agent = await newAgent(u);
    const rzp = await conns.saveConnection(u, { kind: 'razorpay', label: 'Rzp', config: { keyId: 'rzp_test_abcdefgh' }, secret: 'rzp-secret-1111' });
    const sheetKey = JSON.stringify({ client_email: 'bot@proj.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n' });
    const sheet = await conns.saveConnection(u, { kind: 'google_sheets', label: 'Sheet', config: {}, secret: sheetKey });
    for (const id of gen.TEMPLATE_IDS) {
      const d = await gen.templateDraft(u, id, agent.id);
      assert.ok(d.graph.edges.some((x) => x.from === 'start' && x.branch === 'answered') && d.graph.edges.some((x) => x.from === 'start' && x.branch === 'not_answered'), `${id}: starts after the call`);
      for (const nd of d.graph.nodes) {
        if (nd.type === 'payment_link') nd.config.connectionId = rzp.id;
        if (nd.type === 'sheets') { nd.config.connectionId = sheet.id; nd.config.spreadsheetId = '1AbCdEfGhIjKlMnOp'; }
        if (nd.type === 'call') assert.strictEqual(nd.config.agentId, agent.id, 'uses the agent being edited');
      }
      const saved = await svc.saveFollowUps(u, agent.id, { name: d.name, graph: d.graph, rules: d.rules });
      assert.ok(saved.graph.nodes.length >= 5, id);
      if (id === 'collections') {
        assert.deepStrictEqual([d.rules.callWindow.start, d.rules.callWindow.end], ['08:00', '19:00'], 'RBI hours');
        assert.ok(d.rules.instructions.some((x) => /Speak only to the borrower/.test(x)));
      }
    }
    await assert.rejects(gen.templateDraft(u, 'nope', agent.id), (e) => e.code === 'NOT_FOUND');
    await assert.rejects(gen.templateDraft(u, 'hr', (await newAgent(await newUser())).id), (e) => e.code === 'AGENT_NOT_FOUND', "another account's agent");
  });

  // ─── AI assistant of the flow builder ──────────────────────────────────────
  const fa = require('../dist/workflows/flowAssistant');
  const { setTextModelTransportForTests } = require('../dist/services/ai/textModel');
  const { HybridSearchService } = require('../dist/services/HybridSearchService');
  process.env.GEMINI_API_KEY = process.env.GEMINI_API_KEY || 'test-platform-key-not-real';
  /** Runs fn with the model answering from `answers` (in order) and the knowledge search stubbed. */
  async function withModel(answers, fn, kb = []) {
    const calls = [];
    const searches = [];
    const realSearch = HybridSearchService.search;
    HybridSearchService.search = async (opts) => { searches.push(opts); return { results: kb, queryRewritten: opts.query, latencyMs: 1, embeddingMs: 0, dbQueryMs: 0 }; };
    setTextModelTransportForTests({ async generate(req) { calls.push(req); const a = answers.shift(); if (a instanceof Error) throw a; return typeof a === 'string' ? a : JSON.stringify(a); } });
    try { return await fn(calls, searches); } finally { setTextModelTransportForTests(null); HybridSearchService.search = realSearch; }
  }
  const fnode = (id, type, data, x, y) => ({ id, type, position: { x, y }, data: { label: id, ...data } });
  const fedge = (source, target, label) => ({ id: `e-${source}-${target}`, source, target, ...(label ? { label } : {}) });
  const baseFlow = () => ({
    schemaVersion: 1,
    nodes: [fnode('n1', 'conversation', { label: 'Greeting', text: 'Hi, this is Asha from Sunrise Homes.' }, 100, 50), fnode('fn', 'function', { label: 'Lookup', toolName: 'crm', url: 'https://crm.example.com/hook' }, 100, 230), fnode('n3', 'ending', { label: 'Goodbye', text: 'Thank you!' }, 100, 410)],
    edges: [fedge('n1', 'fn'), fedge('fn', 'n3')],
  });

  await test('assistant: Enterprise only; empty, too long and other-account requests are refused', async () => {
    const growth = await newUser('professional');
    await assert.rejects(fa.assistFlow(growth, { message: 'add a step', callFlow: baseFlow() }), (e) => e.code === 'PLAN_REQUIRED');
    const u = await newUser();
    await assert.rejects(fa.assistFlow(u, { message: '   ', callFlow: baseFlow() }), (e) => e.code === 'MESSAGE_REQUIRED');
    await assert.rejects(fa.assistFlow(u, { message: 'x'.repeat(2001), callFlow: baseFlow() }), (e) => e.code === 'MESSAGE_TOO_LONG');
    const theirs = await newAgent(await newUser());
    await assert.rejects(fa.assistFlow(u, { agentId: theirs.id, message: 'add a step', callFlow: baseFlow() }), (e) => e.code === 'AGENT_NOT_FOUND');
  });

  await test('assistant: adds the step asked for, keeps everything else as saved, places it under its parent, uses the knowledge base, saves nothing', async () => {
    const u = await newUser();
    const agent = await newAgent(u);
    const answer = {
      reply: 'Added a budget question after the greeting.',
      callFlow: {
        nodes: [
          { id: 'n1', type: 'conversation', data: { label: 'Greeting', text: 'Hi, this is Asha from Sunrise Homes.' } },
          { id: 'q1', type: 'askQuestion', data: { label: 'Budget', question: 'What budget do you have in mind? Our 2BHK starts at 85 lakh.', variable: 'budget' } },
          { id: 'fn', type: 'function', data: { label: 'Lookup' } },
          { id: 'n3', type: 'ending', data: { label: 'Goodbye', text: 'Thank you!' } },
        ],
        edges: [{ source: 'n1', target: 'q1' }, { source: 'q1', target: 'fn' }, { source: 'fn', target: 'n3' }],
      },
      followUps: null,
    };
    const kb = [{ id: 'k1', kbId: 'kb', content: 'Sunrise Homes 2BHK price: 85 lakh. Possession March 2028.', source: 'prices.pdf', section: '', score: 0.9, matchType: 'hybrid' }];
    const r = await withModel([answer], async (calls, searches) => {
      const res = await fa.assistFlow(u, { agentId: agent.id, message: 'After the greeting ask their budget and mention our 2BHK price', callFlow: baseFlow(), history: [{ role: 'user', text: 'hello' }, { role: 'assistant', text: 'Hi! What would you like to change?' }] });
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].json, true);
      assert.ok(calls[0].timeoutMs > 0 && calls[0].timeoutMs <= 60000);
      assert.deepStrictEqual([searches[0].agentId, searches[0].workspaceId], [agent.id, u], 'searched only this agent\'s knowledge');
      assert.ok(calls[0].prompt.includes('85 lakh'), 'knowledge passage given to the model');
      assert.ok(!calls[0].prompt.includes('crm.example.com'), 'settings the assistant cannot edit are not sent');
      assert.ok(calls[0].prompt.includes('FOLLOW-UPS ARE AVAILABLE'));
      assert.ok(calls[0].prompt.includes('Hi! What would you like to change?'), 'the conversation so far');
      return res;
    }, kb);
    assert.strictEqual(r.reply, 'Added a budget question after the greeting.');
    const by = new Map(r.callFlow.nodes.map((n) => [n.id, n]));
    assert.deepStrictEqual(by.get('n1').position, { x: 100, y: 50 }, 'existing step stays where it was');
    assert.strictEqual(by.get('fn').data.url, 'https://crm.example.com/hook', 'hidden setting kept');
    assert.strictEqual(by.get('fn').type, 'function');
    assert.strictEqual(by.get('q1').position.y, 230, 'new step one row under its parent');
    assert.ok(!r.callFlow.nodes.some((n) => n.id !== 'q1' && n.position.x === by.get('q1').position.x && n.position.y === 230), 'and not on top of another step');
    assert.strictEqual(by.get('q1').data.variable, 'budget');
    assert.ok(r.changes.includes('Added "Budget".'), r.changes.join(' | '));
    assert.strictEqual(r.callFlow.edges.find((e) => e.source === 'fn').id, 'e-fn-n3', 'unchanged link keeps its id');
    assert.strictEqual((await prisma.agent.findUnique({ where: { id: agent.id } })).flowGraph, null, 'nothing saved by the assistant');
  });

  await test('assistant: never invents a transfer number or an agent; a number the business wrote is kept', async () => {
    const u = await newUser();
    const agent = await newAgent(u);
    const theirs = await newAgent(await newUser());
    const proposal = (num, agentId) => ({
      reply: 'Done.',
      callFlow: {
        nodes: [...baseFlow().nodes.map(({ position, ...n }) => n), { id: 't1', type: 'transferCall', data: { label: 'To sales', targetNumber: num } }, { id: 'a1', type: 'agentTransfer', data: { label: 'To support', targetAgentId: agentId } }],
        edges: [...baseFlow().edges, { source: 'n1', target: 't1', label: 'wants a person' }, { source: 'n1', target: 'a1' }],
      },
    });
    const r1 = await withModel([proposal('+91 99999 99999', theirs.id)], () => fa.assistFlow(u, { agentId: agent.id, message: 'If they want a person, transfer the call to sales', callFlow: baseFlow() }));
    const t1 = r1.callFlow.nodes.find((n) => n.id === 't1');
    const a1 = r1.callFlow.nodes.find((n) => n.id === 'a1');
    assert.strictEqual(t1.data.targetNumber, '', 'made-up number removed');
    assert.strictEqual(a1.data.targetAgentId, '', "another account's agent removed");
    assert.ok(r1.notes.some((x) => /phone number to transfer/.test(x)) && r1.notes.some((x) => /choose the agent/.test(x)));
    assert.strictEqual(r1.callFlow.edges.find((e) => e.target === 't1').label, 'wants a person');
    const r2 = await withModel([proposal('+91 98765 43210', agent.id)], () => fa.assistFlow(u, { agentId: agent.id, message: 'Transfer to sales on 98765 43210 if they want a person', callFlow: baseFlow() }));
    assert.strictEqual(r2.callFlow.nodes.find((n) => n.id === 't1').data.targetNumber, '+91 98765 43210');
    assert.strictEqual(r2.callFlow.nodes.find((n) => n.id === 'a1').data.targetAgentId, agent.id);
  });

  await test('assistant: an unrelated change keeps a hand-over to an older agent (account with over 30 agents) and keeps the start step', async () => {
    const u = await newUser();
    const oldest = await newAgent(u);
    for (let i = 0; i < 30; i++) await newAgent(u);
    const agent = await newAgent(u);
    const flow = baseFlow();
    flow.nodes.unshift(fnode('st', 'start', { label: 'Start', text: 'Namaste! Sunrise Homes se Asha bol rahi hoon.' }, 100, -130));
    flow.edges.unshift(fedge('st', 'n1'));
    flow.nodes.push(fnode('a1', 'agentTransfer', { label: 'To support', targetAgentId: oldest.id }, 400, 230));
    flow.edges.push(fedge('n1', 'a1'));
    // The model changes the greeting and leaves the start step out of its answer.
    const answer = {
      reply: 'Made the greeting warmer.',
      callFlow: {
        nodes: [
          { id: 'n1', type: 'conversation', data: { label: 'Greeting', text: 'Hello! Thanks for calling Sunrise Homes.' } },
          { id: 'fn', type: 'function', data: { label: 'Lookup' } },
          { id: 'n3', type: 'ending', data: { label: 'Goodbye', text: 'Thank you!' } },
          { id: 'a1', type: 'agentTransfer', data: { label: 'To support', targetAgentId: oldest.id } },
        ],
        edges: [{ source: 'n1', target: 'fn' }, { source: 'fn', target: 'n3' }, { source: 'n1', target: 'a1' }],
      },
    };
    const r = await withModel([answer], () => fa.assistFlow(u, { agentId: agent.id, message: 'make the greeting warmer', callFlow: flow }));
    const by = new Map(r.callFlow.nodes.map((n) => [n.id, n]));
    assert.strictEqual(by.get('a1').data.targetAgentId, oldest.id, 'hand-over to an older agent of the account kept');
    assert.ok(!r.notes.some((x) => /choose the agent/.test(x)), r.notes.join(' | '));
    assert.ok(by.has('st'), 'start step kept');
    assert.strictEqual(by.get('st').data.text, 'Namaste! Sunrise Homes se Asha bol rahi hoon.');
    assert.ok(r.callFlow.edges.some((e) => e.source === 'st' && e.target === 'n1'), 'its link kept');
    assert.strictEqual(by.get('n1').data.text, 'Hello! Thanks for calling Sunrise Homes.');
  });

  await test('assistant: asks before removing most of the flow, removes when asked; an unclear request changes nothing', async () => {
    const u = await newUser();
    const flow = baseFlow();
    flow.nodes.push(fnode('n4', 'conversation', { text: 'a' }, 400, 50), fnode('n5', 'conversation', { text: 'b' }, 400, 230));
    flow.edges.push(fedge('n3', 'n4'));
    const onlyGreeting = { reply: 'Kept only the greeting.', callFlow: { nodes: [{ id: 'n1', type: 'conversation', data: { label: 'Greeting', text: 'Hi' } }], edges: [] } };
    const r1 = await withModel([onlyGreeting], () => fa.assistFlow(u, { message: 'make it shorter', callFlow: flow }));
    assert.strictEqual(r1.callFlow, null, 'not removed without being asked');
    assert.match(r1.reply, /remove/i);
    const r2 = await withModel([{ ...onlyGreeting }], () => fa.assistFlow(u, { message: 'remove all steps except the greeting', callFlow: flow }));
    assert.strictEqual(r2.callFlow.nodes.length, 1);
    assert.ok(r2.changes.some((x) => /^Removed/.test(x)) || r2.changes.length > 0);
    const r3 = await withModel([{ reply: 'Which step do you mean, the greeting or the goodbye?', callFlow: null, followUps: null }], () => fa.assistFlow(u, { message: 'change that one', callFlow: flow }));
    assert.deepStrictEqual([r3.callFlow, r3.followUps], [null, null]);
    assert.match(r3.reply, /Which step/);
  });

  await test('assistant: a bad answer is retried once with the problems, then a clear error', async () => {
    const u = await newUser();
    const bad = { reply: 'ok', callFlow: { nodes: [...baseFlow().nodes.map(({ position, ...n }) => n), { id: 'x', type: 'teleport', data: {} }], edges: baseFlow().edges } };
    const good = { reply: 'ok', callFlow: { nodes: [...baseFlow().nodes.map(({ position, ...n }) => n), { id: 'x', type: 'note', data: { label: 'Note', noteText: 'Check prices weekly' } }], edges: baseFlow().edges } };
    await withModel([bad, good], async (calls) => {
      const r = await fa.assistFlow(u, { message: 'add a note to check prices weekly', callFlow: baseFlow() });
      assert.strictEqual(calls.length, 2);
      assert.match(calls[1].prompt, /YOUR LAST ANSWER COULD NOT BE USED[\s\S]*teleport/);
      assert.strictEqual(r.callFlow.nodes.find((n) => n.id === 'x').data.noteText, 'Check prices weekly');
    });
    await withModel(['not json', '{"reply": "x", "callFlow": {"nodes": "nope"}}'], async () => {
      await assert.rejects(fa.assistFlow(u, { message: 'add a note', callFlow: baseFlow() }), (e) => e.code === 'AI_BAD_OUTPUT');
    });
  });

  await test("assistant: follow-up changes use only this account's apps, call with this agent, keep step positions; none without a saved agent", async () => {
    const u = await newUser();
    const agent = await newAgent(u);
    const theirConn = await conns.saveConnection(await newUser(), { kind: 'razorpay', label: 'Theirs', config: { keyId: 'rzp_test_abcdefgh' }, secret: 'rzp-secret-4444' });
    const current = { graph: { nodes: [{ id: 'start', type: 'start', label: 'After the call', config: {}, position: { x: 0, y: 0 } }, { id: 'n', type: 'notify', label: 'Team', config: { message: 'x' }, position: { x: 500, y: 500 } }], edges: [{ id: 'e1', from: 'start', to: 'n', branch: 'answered' }] }, rules: {} };
    const answer = {
      reply: 'Added a reminder.',
      followUps: {
        nodes: [
          { id: 'start', type: 'start', label: 'After the call', config: {} },
          { id: 'n', type: 'notify', label: 'Team', config: { message: 'x' } },
          { id: 'p', type: 'payment_link', label: 'Link', config: { connectionId: theirConn.id, amount: '{{amount_due}}', description: 'EMI' } },
          { id: 'c', type: 'call', label: 'Call again', config: { agentId: 'someone-else', goal: 'Remind' } },
        ],
        edges: [{ from: 'start', to: 'n', branch: 'answered' }, { from: 'start', to: 'p', branch: 'not_answered' }, { from: 'p', to: 'c' }],
      },
    };
    const r = await withModel([answer], () => fa.assistFlow(u, { agentId: agent.id, message: 'If they miss the EMI reminder call, send a payment link and call again', callFlow: baseFlow(), followUps: current }));
    const by = new Map(r.followUps.graph.nodes.map((n) => [n.id, n]));
    assert.strictEqual(by.get('c').config.agentId, agent.id, 'calls use this agent');
    assert.strictEqual(by.get('p').config.connectionId || '', '', "another account's app removed");
    assert.deepStrictEqual(by.get('n').position, { x: 500, y: 500 }, 'existing step keeps its place');
    assert.ok(r.followUps.issues.some((x) => /connectionId/.test(x)), 'missing app listed');
    assert.deepStrictEqual([r.followUps.rules.callWindow.start, r.followUps.rules.callWindow.end], ['09:00', '19:00'], 'collections hours (RBI: no calls after 19:00) for EMI reminders');
    assert.ok(r.followUps.rules.instructions.some((x) => /Speak only to the borrower/.test(x)), 'collections conduct rules');
    assert.strictEqual(r.callFlow, null);
    // Not saved yet (no agent): follow-ups are not offered and a proposal is ignored.
    const r2 = await withModel([answer], async (calls) => {
      const res = await fa.assistFlow(u, { message: 'send a WhatsApp after the call', callFlow: baseFlow() });
      assert.ok(calls[0].prompt.includes('FOLLOW-UPS ARE NOT AVAILABLE'));
      return res;
    });
    assert.strictEqual(r2.followUps, null);
    assert.ok(r2.notes.some((x) => /Save the agent first/.test(x)));
  });

  await test('assistant daily limit: 25 a day, every message counts, the 26th is refused before the model; our failures are given back; simultaneous messages never pass it; admins unlimited', async () => {
    const quota = require('../dist/workflows/assistantQuota');
    const today = quota.istDay();
    const setUsed = (userId, n) => prisma.flowAssistantDaily.upsert({ where: { userId_day: { userId, day: today } }, create: { userId, day: today, messages: n }, update: { messages: n } });
    const usedOf = async (userId) => (await prisma.flowAssistantDaily.findUnique({ where: { userId_day: { userId, day: today } } }))?.messages ?? 0;
    const question = { reply: 'Which step do you mean?', callFlow: null, followUps: null };
    const u = await newUser();
    assert.strictEqual(quota.ASSISTANT_DAILY_LIMIT, 25);
    // A message answered with only a question still counts; the answer reports the count and the time.
    const r1 = await withModel([question], () => fa.assistFlow(u, { message: 'change that one', callFlow: baseFlow() }));
    assert.deepStrictEqual([r1.usage.used, r1.usage.limit], [1, 25]);
    assert.ok(r1.usage.tookMs >= 0 && r1.estimate.baseMs > 0 && r1.estimate.perStepMs > 0);
    assert.strictEqual(await usedOf(u), 1);
    // Its tokens are recorded under the assistant's own name in the admin console's AI usage.
    await require('../dist/services/usage/GeminiUsageMeter').GeminiUsageMeter.flush();
    const usage = await prisma.geminiUsageEvent.findFirst({ where: { userId: u, source: 'flow_assistant' } });
    assert.ok(usage, 'usage recorded as flow_assistant');
    // The 25th is allowed; the 26th is refused and the model is never asked.
    await setUsed(u, 24);
    const r25 = await withModel([question], () => fa.assistFlow(u, { message: 'change that one', callFlow: baseFlow() }));
    assert.strictEqual(r25.usage.used, 25);
    await withModel([question], async (calls) => {
      await assert.rejects(fa.assistFlow(u, { message: 'change that one', callFlow: baseFlow() }), (e) => e.code === 'ASSISTANT_DAILY_LIMIT' && e.statusCode === 429 && /midnight/.test(e.message));
      assert.strictEqual(calls.length, 0, 'no AI tokens spent on a refused message');
    });
    assert.strictEqual(await usedOf(u), 25);
    // A request refused before the model (empty message) is not counted.
    const v = await newUser();
    await assert.rejects(fa.assistFlow(v, { message: '  ', callFlow: baseFlow() }), (e) => e.code === 'MESSAGE_REQUIRED');
    assert.strictEqual(await usedOf(v), 0);
    // The AI service failing, or answering twice with something unusable, gives the message back.
    await setUsed(v, 10);
    const { TextModelError } = require('../dist/services/ai/textModel');
    await withModel([new TextModelError('timeout', 'slow')], () => assert.rejects(fa.assistFlow(v, { message: 'add a note', callFlow: baseFlow() })));
    assert.strictEqual(await usedOf(v), 10, 'timeout given back');
    await withModel(['not json', 'still not json'], () => assert.rejects(fa.assistFlow(v, { message: 'add a note', callFlow: baseFlow() }), (e) => e.code === 'AI_BAD_OUTPUT'));
    assert.strictEqual(await usedOf(v), 10, 'unusable answers given back');
    // Five messages at the same moment with 2 left: exactly 2 go through.
    const w = await newUser();
    await setUsed(w, 23);
    const settled = await withModel(Array.from({ length: 5 }, () => question), () => Promise.allSettled(Array.from({ length: 5 }, () => fa.assistFlow(w, { message: 'change that one', callFlow: baseFlow() }))));
    assert.strictEqual(settled.filter((x) => x.status === 'fulfilled').length, 2);
    assert.ok(settled.filter((x) => x.status === 'rejected').every((x) => x.reason.code === 'ASSISTANT_DAILY_LIMIT'));
    assert.strictEqual(await usedOf(w), 25);
    // A new day (India time) starts again.
    const tomorrow = new Date(Date.now() + 86400_000);
    assert.strictEqual((await quota.takeAssistantMessage(u, 25, tomorrow)).used, 1);
    // Admin accounts are not limited.
    const admin = await newUser('admin');
    await setUsed(admin, 25);
    const ra = await withModel([question], () => fa.assistFlow(admin, { message: 'change that one', callFlow: baseFlow() }));
    assert.deepStrictEqual([ra.usage.used, ra.usage.limit], [26, null]);
    // The builder learns the count when it opens.
    const acc = await svc.builderAccess(u);
    assert.deepStrictEqual(acc.assistantUsage, { used: 25, limit: 25 });
    assert.ok(acc.assistantEstimate && acc.assistantEstimate.baseMs > 0);
    assert.strictEqual((await svc.builderAccess(await newUser('professional'))).assistantUsage, null, 'no assistant, no count');
  });

  await test('assistant time estimate: a default until 5 answers exist, then scaled by how fast the last 7 days really were', async () => {
    const quota = require('../dist/workflows/assistantQuota');
    // A day far ahead, so other tests' answers are not in the window.
    const now = new Date('2031-03-10T06:30:00.000Z');
    const day = quota.istDay(now);
    // Rows of an earlier run on a reused test database (test database only, days years ahead).
    await prisma.flowAssistantDaily.deleteMany({ where: { day: { gte: '2031-03-01', lte: '2031-03-31' } } });
    assert.strictEqual(quota.defaultEstimateMs(0), 4000);
    assert.strictEqual(quota.defaultEstimateMs(12), 10000);
    assert.strictEqual(quota.defaultEstimateMs(10_000), quota.defaultEstimateMs(120), 'capped');
    const u = await newUser();
    await prisma.flowAssistantDaily.create({ data: { userId: u, day, messages: 4, answered: 4, answerMs: 4 * 20000, modelMs: 4 * 10000 } });
    assert.deepStrictEqual(await quota.assistantEstimate(now), { baseMs: 4000, perStepMs: 500, measured: false }, 'not enough answers yet');
    const v = await newUser();
    await prisma.flowAssistantDaily.create({ data: { userId: v, day, messages: 6, answered: 6, answerMs: 6 * 20000, modelMs: 6 * 10000 } });
    assert.deepStrictEqual(await quota.assistantEstimate(now), { baseMs: 8000, perStepMs: 1000, measured: true }, 'answers took twice the default');
    assert.deepStrictEqual(await quota.assistantEstimate(new Date('2031-03-25T06:30:00.000Z')), { baseMs: 4000, perStepMs: 500, measured: false }, 'older than 7 days is not used');
    // One stuck answer is capped, so it cannot blow up the estimate.
    await quota.takeAssistantMessage(v, 25, now);
    await quota.recordAssistantAnswer(v, day, 10 * 60_000, 12);
    const row = await prisma.flowAssistantDaily.findUnique({ where: { userId_day: { userId: v, day } } });
    assert.strictEqual(row.answerMs, 6 * 20000 + 120000);
    assert.strictEqual(row.modelMs, 6 * 10000 + 10000);
  });

  await test('data retention removes finished runs and old log entries, keeps runs in progress', async () => {
    const { DataRetentionJob } = require('../dist/services/DataRetentionJob');
    const u = await newUser('enterprise', { dataRetentionDays: 30 });
    await activeWorkflow(u, { nodes: [node('s', 'start'), node('w', 'wait', { minutes: 60 })], edges: [edge('s', 'w')] });
    const w = await prisma.workflow.findFirst({ where: { userId: u } });
    const old = new Date(Date.now() - 40 * 86400_000);
    const done = await prisma.workflowRun.create({ data: { workflowId: w.id, userId: u, contactKey: '+919812345630', status: 'done', completedAt: old, createdAt: old, triggerType: 'list' } });
    const live = await prisma.workflowRun.create({ data: { workflowId: w.id, userId: u, contactKey: '+919812345631', status: 'waiting', createdAt: old, nextRunAt: new Date(), triggerType: 'list' } });
    await prisma.workflowEvent.create({ data: { userId: u, workflowId: w.id, kind: 'step', message: 'old', createdAt: old } });
    await prisma.workflowEvent.create({ data: { userId: u, workflowId: w.id, kind: 'step', message: 'new' } });
    await DataRetentionJob.purgeAllExpiredData();
    assert.strictEqual(await prisma.workflowRun.count({ where: { id: done.id } }), 0);
    assert.strictEqual(await prisma.workflowRun.count({ where: { id: live.id } }), 1);
    const msgs = (await prisma.workflowEvent.findMany({ where: { userId: u } })).map((e) => e.message);
    assert.ok(!msgs.includes('old') && msgs.includes('new'));
  });

  await test('a step that fails with no "If it fails" link stops the run; it never carries on as if it worked', async () => {
    const u = await newUser();
    const rzp = await conns.saveConnection(u, { kind: 'razorpay', label: 'R', config: { keyId: 'rzp_test_abcdefgh' }, secret: 'rzp-secret-2222' });
    await activeWorkflow(u, {
      nodes: [node('s', 'start'), node('p', 'payment_link', { connectionId: rzp.id, amount: '{{amount_due}}', description: 'Dues' }), node('n', 'notify', { message: 'Pay here {{payment_link_url}}' })],
      edges: [edge('s', 'p'), edge('p', 'n')],
    });
    const run = await listRun(u, { phone: '9812345640', vars: { amount_due: 'not a number' } });
    await step(run.id, WED_NOON);
    const r = await step(run.id, WED_NOON);
    assert.strictEqual(r.status, 'failed');
    assert.strictEqual(r.outcome, 'step_failed');
    assert.strictEqual(r.nodeId, 'p', 'the next step was not reached');
    assert.strictEqual(await prisma.systemAlert.count({ where: { userId: u } }), 0, 'no message with an empty link');
  });

  await test('with an "If it fails" link, a failed step takes it', async () => {
    const u = await newUser();
    const rzp = await conns.saveConnection(u, { kind: 'razorpay', label: 'R', config: { keyId: 'rzp_test_abcdefgh' }, secret: 'rzp-secret-3333' });
    await activeWorkflow(u, {
      nodes: [node('s', 'start'), node('p', 'payment_link', { connectionId: rzp.id, amount: '{{amount_due}}', description: 'Dues' }), node('n', 'notify', { message: 'ok' }), node('t', 'notify', { message: 'Team: no link for {{name}}' })],
      edges: [edge('s', 'p'), edge('p', 'n'), edge('p', 't', 'failed')],
    });
    const run = await listRun(u, { phone: '9812345641', vars: { amount_due: '' } });
    await step(run.id, WED_NOON);
    const r = await step(run.id, WED_NOON);
    assert.strictEqual(r.nodeId, 't');
  });

  await test('an opt-out on a step with no "If it fails" link stops the run as opted out', async () => {
    const u = await newUser();
    await activeWorkflow(u, {
      nodes: [node('s', 'start'), node('w', 'whatsapp', { templateName: 'hello', variables: [] }), node('n', 'notify', { message: 'after' })],
      edges: [edge('s', 'w'), edge('w', 'n')],
    });
    await svc.addOptOut(u, { channel: 'whatsapp', address: '9812345642' });
    const run = await listRun(u, { phone: '9812345642' });
    await step(run.id, WED_NOON);
    const r = await step(run.id, WED_NOON);
    assert.strictEqual(r.status, 'stopped');
    assert.strictEqual(r.outcome, 'opted_out');
  });

  await test('a call the platform refuses (no minutes left) shows the reason and nobody is dialled', async () => {
    const u = await newUser('enterprise', { minutesRemainingSeconds: 0, callingBalanceMinutes: 0 });
    const agent = await newAgent(u);
    await activeWorkflow(u, { nodes: [node('s', 'start'), node('c', 'call', { agentId: agent.id, goal: 'x' })], edges: [edge('s', 'c')] });
    const run = await listRun(u, { phone: '9812345643' });
    await step(run.id, WED_NOON);
    const r = await step(run.id, WED_NOON);
    assert.strictEqual(r.status, 'waiting', 'retried later');
    assert.match(r.lastError || '', /The call was not placed: .*minutes/i);
    assert.strictEqual(await prisma.call.count({ where: { userId: u } }), 0);
  });

  await test('no email is sent without a working unsubscribe link', async () => {
    const u = await newUser();
    const mail = await conns.saveConnection(u, { kind: 'email_smtp', label: 'M', config: { host: 'smtp.example.com', port: 587, username: 'a@example.com', fromEmail: 'a@example.com' }, secret: 'pw-1234' });
    await activeWorkflow(u, { nodes: [node('s', 'start'), node('e', 'email', { connectionId: mail.id, subject: 'Hi', body: 'Hello' })], edges: [edge('s', 'e')] });
    const run = await listRun(u, { email: 'person@example.com' });
    const saved = process.env.PUBLIC_URL;
    const { env } = require('../dist/config/env');
    const before = env.PUBLIC_URL;
    env.PUBLIC_URL = '';
    try {
      await step(run.id, WED_NOON);
      const r = await step(run.id, WED_NOON);
      assert.match(r.lastError || '', /unsubscribe/);
    } finally { env.PUBLIC_URL = before; process.env.PUBLIC_URL = saved; }
  });

  console.log(`\n${passed}/${total} passed`);
  await prisma.$disconnect();
  process.exit(passed === total ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
