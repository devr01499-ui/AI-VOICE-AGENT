import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { AppError } from '../types/errors';
import { WhatsAppService } from '../services/whatsapp/WhatsAppService';
import { emptyGraph, GraphError, parseGraph, parseRules, WfGraph, WfRules } from './types';
import { contactKeyOf } from './helpers';
import { startWorkflowEngine, stopWorkflowEngine, unsubscribeSignature } from './WorkflowEngine';
import { assistantPlanAllowed, followUpsPlanAllowed, FOLLOW_UPS_PLAN_MESSAGE, isAdminAccount, MAX_ACTIVE_FOLLOW_UPS } from './access';
import { ASSISTANT_DAILY_LIMIT, AssistantEstimate, AssistantUsage, assistantEstimate, assistantUsage } from './assistantQuota';

/**
 * "After the call" follow-ups of a conversational agent (docs/WORKFLOWS_DESIGN.md, owner 2026-12-24):
 * one set per agent, saved and switched on from the agent's flow builder. Runs start after every call
 * of the agent, from the event link (the agent calls first), or as a test run.
 * Every function takes the workspace owner's id and checks that the agent belongs to that account.
 */

const ACTIVE_STATUSES = ['pending', 'waiting', 'running'];

function planError(): AppError {
  return new AppError(403, 'PLAN_REQUIRED', FOLLOW_UPS_PLAN_MESSAGE);
}

async function ownerOf(userId: string) {
  return prisma.user.findUnique({ where: { id: userId }, select: { id: true, accountType: true, email: true, accountStatus: true, planExpiresAt: true } });
}

export async function assertFollowUpsPlan(userId: string): Promise<void> {
  if (!followUpsPlanAllowed(await ownerOf(userId))) throw planError();
}

/** What the flow builder may offer this account (decided here, shown by the browser). */
export async function builderAccess(userId: string): Promise<{ followUps: boolean; assistant: boolean; maxActiveFollowUps: number; assistantUsage: AssistantUsage | null; assistantEstimate: AssistantEstimate | null }> {
  const owner = await ownerOf(userId);
  const assistant = assistantPlanAllowed(owner);
  const [usage, estimate] = assistant
    ? await Promise.all([assistantUsage(userId, isAdminAccount(owner) ? null : ASSISTANT_DAILY_LIMIT), assistantEstimate()])
    : [null, null];
  return { followUps: followUpsPlanAllowed(owner), assistant, maxActiveFollowUps: MAX_ACTIVE_FOLLOW_UPS, assistantUsage: usage, assistantEstimate: estimate };
}

/** The agent, only if it belongs to this account. */
async function agentOf(userId: string, agentId: unknown): Promise<{ id: string; name: string }> {
  const id = typeof agentId === 'string' ? agentId.trim() : '';
  const agent = id ? await prisma.agent.findFirst({ where: { id, userId }, select: { id: true, name: true } }) : null;
  if (!agent) throw new AppError(404, 'AGENT_NOT_FOUND', 'Agent not found. Save the agent first.');
  return agent;
}

async function rowOf(userId: string, agentId: string) {
  return prisma.workflow.findUnique({ where: { userId_agentId: { userId, agentId } } });
}

export type FollowUpsView = {
  id: string | null; agentId: string; name: string; description: string; status: string; graph: WfGraph; rules: WfRules;
  version: number; hookTokenLast4: string | null; activatedAt: Date | null; updatedAt: Date | null;
  counts: { active: number; done: number; stopped: number; failed: number };
};

export async function getFollowUps(userId: string, agentId: unknown): Promise<{ allowed: boolean; activeElsewhere: number; maxActive: number; followUps: FollowUpsView }> {
  const agent = await agentOf(userId, agentId);
  const allowed = followUpsPlanAllowed(await ownerOf(userId));
  const activeElsewhere = await prisma.workflow.count({ where: { userId, status: 'active', agentId: { not: null }, NOT: { agentId: agent.id } } });
  const w = await rowOf(userId, agent.id);
  if (!w) {
    return {
      allowed, activeElsewhere, maxActive: MAX_ACTIVE_FOLLOW_UPS,
      followUps: { id: null, agentId: agent.id, name: `Follow-ups: ${agent.name}`.slice(0, 80), description: '', status: 'draft', graph: emptyGraph(), rules: parseRules({}), version: 0, hookTokenLast4: null, activatedAt: null, updatedAt: null, counts: { active: 0, done: 0, stopped: 0, failed: 0 } },
    };
  }
  const grouped = await prisma.workflowRun.groupBy({ by: ['status'], where: { workflowId: w.id }, _count: { _all: true } });
  const n = (s: string[]) => grouped.filter((g) => s.includes(g.status)).reduce((a, g) => a + g._count._all, 0);
  let graph: WfGraph;
  try { graph = parseGraph(w.graph); } catch { graph = (w.graph as any) || emptyGraph(); }
  let rules: WfRules;
  try { rules = parseRules(w.rules); } catch { rules = parseRules({}); }
  return {
    allowed, activeElsewhere, maxActive: MAX_ACTIVE_FOLLOW_UPS,
    followUps: {
      id: w.id, agentId: agent.id, name: w.name, description: w.description, status: w.status, graph, rules, version: w.version,
      hookTokenLast4: w.hookTokenLast4, activatedAt: w.activatedAt, updatedAt: w.updatedAt,
      counts: { active: n(ACTIVE_STATUSES), done: n(['done']), stopped: n(['stopped']), failed: n(['failed']) },
    },
  };
}

/** Checks that every agent and connection a step uses belongs to this account and is the right kind. */
async function checkReferences(userId: string, graph: WfGraph): Promise<void> {
  const issues: string[] = [];
  const agentIds = new Set<string>();
  const connections = new Map<string, string>();
  for (const n of graph.nodes) {
    const c: any = n.config;
    if (n.type === 'call') agentIds.add(c.agentId);
    if (n.type === 'email') connections.set(c.connectionId, 'email_smtp');
    if (n.type === 'payment_link') connections.set(c.connectionId, 'razorpay');
    if (n.type === 'sheets') connections.set(c.connectionId, 'google_sheets');
    if (n.type === 'http' && c.connectionId) connections.set(c.connectionId, 'http');
  }
  if (agentIds.size) {
    const found = await prisma.agent.findMany({ where: { userId, id: { in: [...agentIds] } }, select: { id: true } });
    if (found.length !== agentIds.size) issues.push('A call step uses a voice agent that is not in this account.');
  }
  if (connections.size) {
    const rows = await prisma.workflowConnection.findMany({ where: { userId, id: { in: [...connections.keys()] } }, select: { id: true, kind: true } });
    for (const [id, kind] of connections) {
      const row = rows.find((r) => r.id === id);
      if (!row) issues.push('A step uses an app connection that does not exist any more.');
      else if (row.kind !== kind) issues.push('A step uses the wrong kind of app connection.');
    }
  }
  if (issues.length) throw new GraphError([...new Set(issues)]);
}

function graphErrorToApp(err: unknown): never {
  if (err instanceof GraphError) throw new AppError(400, 'INVALID_FOLLOW_UPS', err.issues.join(' '));
  throw err;
}

export async function saveFollowUps(userId: string, agentId: unknown, input: { name?: unknown; description?: unknown; graph?: unknown; rules?: unknown }): Promise<FollowUpsView> {
  await assertFollowUpsPlan(userId);
  const agent = await agentOf(userId, agentId);
  const name = String(input.name ?? '').trim().slice(0, 80) || `Follow-ups: ${agent.name}`.slice(0, 80);
  const description = String(input.description ?? '').slice(0, 8000);
  let graph: WfGraph;
  let rules: WfRules;
  try {
    graph = parseGraph(input.graph ?? emptyGraph());
    rules = parseRules(input.rules ?? {});
    await checkReferences(userId, graph);
  } catch (err) { graphErrorToApp(err); }
  await prisma.workflow.upsert({
    where: { userId_agentId: { userId, agentId: agent.id } },
    create: { userId, agentId: agent.id, name, description, graph: graph as any, rules: rules as any },
    update: { name, description, graph: graph as any, rules: rules as any, version: { increment: 1 } },
  });
  return (await getFollowUps(userId, agent.id)).followUps;
}

export async function setFollowUpsStatus(userId: string, agentId: unknown, status: unknown): Promise<FollowUpsView> {
  if (status !== 'active' && status !== 'paused') throw new AppError(400, 'INVALID_STATUS', 'Choose on or off.');
  const agent = await agentOf(userId, agentId);
  const w = await rowOf(userId, agent.id);
  if (!w) throw new AppError(404, 'NOT_FOUND', 'Save the follow-ups first.');
  if (status === 'active') {
    await assertFollowUpsPlan(userId);
    try {
      const graph = parseGraph(w.graph);
      parseRules(w.rules);
      await checkReferences(userId, graph);
      if (graph.nodes.length < 2 || !graph.edges.length) throw new GraphError(['Add at least one step after the call before switching the follow-ups on.']);
    } catch (err) { graphErrorToApp(err); }
  }
  // One switch at a time per account, so two agents switched on together cannot pass the limit.
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `follow_ups:${userId}`);
    if (status === 'active') {
      const current = await tx.workflow.findFirst({ where: { id: w.id, userId }, select: { status: true } });
      if (current?.status !== 'active') {
        const others = await tx.workflow.count({ where: { userId, status: 'active', agentId: { not: null }, NOT: { id: w.id } } });
        if (others >= MAX_ACTIVE_FOLLOW_UPS) {
          throw new AppError(409, 'FOLLOW_UPS_LIMIT', `Follow-ups are already on for ${MAX_ACTIVE_FOLLOW_UPS} agents. Switch one of them off first.`);
        }
      }
    }
    await tx.workflow.update({ where: { id: w.id }, data: { status, ...(status === 'active' ? { activatedAt: new Date() } : {}) } });
  });
  await prisma.workflowEvent.create({ data: { userId, workflowId: w.id, kind: 'trigger', message: status === 'active' ? 'Follow-ups switched on.' : 'Follow-ups switched off: runs wait where they are.' } });
  return (await getFollowUps(userId, agent.id)).followUps;
}

/** Deletes the agent's follow-ups with their runs and log. App connections stay. */
export async function deleteFollowUps(userId: string, agentId: unknown): Promise<boolean> {
  const agent = await agentOf(userId, agentId);
  const w = await rowOf(userId, agent.id);
  if (!w) return false;
  await prisma.workflowEvent.deleteMany({ where: { userId, workflowId: w.id } });
  await prisma.workflow.delete({ where: { id: w.id } });
  return true;
}

// ─── Event link token ───────────────────────────────────────────────────────

const hashToken = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

/** A new secret for the event link, shown once. The old one stops working. */
export async function rotateHookToken(userId: string, agentId: unknown): Promise<{ token: string }> {
  await assertFollowUpsPlan(userId);
  const agent = await agentOf(userId, agentId);
  const w = await rowOf(userId, agent.id);
  if (!w) throw new AppError(404, 'NOT_FOUND', 'Save the follow-ups first.');
  const token = `wfh_${crypto.randomBytes(24).toString('base64url')}`;
  await prisma.workflow.update({ where: { id: w.id }, data: { hookTokenHash: hashToken(token), hookTokenLast4: token.slice(-4) } });
  return { token };
}

// ─── Starting runs ──────────────────────────────────────────────────────────

export type StartInput = {
  phone?: unknown; email?: unknown; name?: unknown; vars?: unknown; dedupeKey?: unknown;
  whatsappOptIn?: unknown; optInSource?: unknown;
};

type StartResult = { ok: true; runId: string } | { ok: false; reason: string };

const RESERVED_VARS = ['call', 'row', 'phone', 'email', 'name', 'decision'];
const BUSY_REASON = 'This person is already in these follow-ups.';
const DUPLICATE_REASON = 'Already started (same reference).';

function cleanVars(raw: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 50)) {
    const key = String(k).trim().replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40);
    if (!key || RESERVED_VARS.includes(key) || key.startsWith('workflow_')) continue;
    if (typeof v === 'number' || typeof v === 'boolean') out[key] = v;
    else if (v !== null && v !== undefined && typeof v !== 'object') out[key] = String(v).slice(0, 1000);
  }
  return out;
}

/**
 * Starts one person on the agent's follow-ups. A person already in an active run of these follow-ups
 * is not started twice (except test runs). `dedupeKey` lets a caller (event, call scan) retry safely.
 */
export async function startRun(
  workflow: { id: string; userId: string },
  input: StartInput,
  triggerType: 'event' | 'after_call' | 'test',
  extra: { startNodeId?: string; waitFor?: Record<string, unknown> } = {},
): Promise<StartResult> {
  const contact = contactKeyOf(input.phone as string, input.email as string);
  if (!contact) return { ok: false, reason: 'No valid phone number or email.' };
  if (triggerType !== 'test') {
    const busy = await prisma.workflowRun.findFirst({ where: { workflowId: workflow.id, contactKey: contact.key, status: { in: ACTIVE_STATUSES } }, select: { id: true } });
    if (busy) return { ok: false, reason: BUSY_REASON };
  }
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 100) : '';
  const vars = { ...cleanVars(input.vars), name, phone: contact.phone || '', email: contact.email || '' };
  if (input.whatsappOptIn === true && contact.phone) {
    const source = String(input.optInSource || '').trim().slice(0, 300);
    if (!source) return { ok: false, reason: 'WhatsApp opt-in needs a source (where the person agreed).' };
    await WhatsAppService.recordAttestedOptIn(workflow.userId, contact.phone, `Business confirmed opt-in when starting follow-ups (${triggerType}): ${source}`);
  }
  const dedupeKey = typeof input.dedupeKey === 'string' && input.dedupeKey.trim() ? `${triggerType}:${input.dedupeKey.trim().slice(0, 150)}` : null;
  if (dedupeKey && await prisma.workflowRun.findFirst({ where: { workflowId: workflow.id, dedupeKey }, select: { id: true } })) {
    return { ok: false, reason: DUPLICATE_REASON };
  }
  const trigger = triggerType === 'after_call' ? 'after the call' : triggerType === 'event' ? 'event link' : 'test';
  try {
    const run = await prisma.workflowRun.create({
      data: {
        workflowId: workflow.id, userId: workflow.userId, contactKey: contact.key, phone: contact.phone, email: contact.email,
        name: name || null, vars: vars as any, status: 'pending', nodeId: extra.startNodeId || null, nextRunAt: new Date(),
        waitFor: (extra.waitFor as any) ?? undefined, triggerType, dedupeKey,
      },
    });
    await prisma.workflowEvent.create({ data: { userId: workflow.userId, workflowId: workflow.id, runId: run.id, contactKey: contact.key, kind: 'trigger', message: `Started (${trigger}) for ${name || contact.key}.` } });
    return { ok: true, runId: run.id };
  } catch (err: any) {
    if (err?.code === 'P2002') return { ok: false, reason: DUPLICATE_REASON };
    throw err;
  }
}

function startNodeOf(w: { graph: unknown }) {
  return parseGraph(w.graph).nodes.find((n) => n.type === 'start')!;
}

/**
 * A test run for the business's own number/email: it moves even while the follow-ups are off (the
 * engine claims test runs of switched-off follow-ups), places no first call, and goes on as if the
 * call was answered or not, as the business chose.
 */
export async function testRun(userId: string, agentId: unknown, body: StartInput & { outcome?: unknown }) {
  await assertFollowUpsPlan(userId);
  const agent = await agentOf(userId, agentId);
  const w = await rowOf(userId, agent.id);
  if (!w) throw new AppError(404, 'NOT_FOUND', 'Save the follow-ups first.');
  let startId = '';
  try {
    const graph = parseGraph(w.graph);
    await checkReferences(userId, graph);
    if (graph.nodes.length < 2 || !graph.edges.length) throw new GraphError(['Add at least one step after the call before testing.']);
    startId = graph.nodes.find((n) => n.type === 'start')!.id;
  } catch (err) { graphErrorToApp(err); }
  const answered = body.outcome !== 'not_answered';
  const res = await startRun(w, body, 'test', { startNodeId: startId, waitFor: { type: 'test_outcome', answered } });
  if (!res.ok) throw new AppError(400, 'NOT_STARTED', res.reason);
  return res;
}

/** Event link: POST from the customer's own system with the follow-ups' secret. The agent calls first. */
export async function handleHook(token: string, body: StartInput): Promise<StartResult> {
  if (!/^wfh_[A-Za-z0-9_-]{20,60}$/.test(token)) return { ok: false, reason: 'unauthorized' };
  const w = await prisma.workflow.findFirst({ where: { hookTokenHash: hashToken(token) } });
  if (!w || !w.hookTokenHash || !crypto.timingSafeEqual(Buffer.from(w.hookTokenHash), Buffer.from(hashToken(token)))) return { ok: false, reason: 'unauthorized' };
  if (!w.agentId) return { ok: false, reason: 'These follow-ups belong to the removed Workflows page. Set them up again in the agent\'s flow builder.' };
  if (!followUpsPlanAllowed(await ownerOf(w.userId))) return { ok: false, reason: 'Follow-ups need the Growth plan or above.' };
  if (w.status !== 'active') return { ok: false, reason: 'The follow-ups are switched off.' };
  let start;
  try { start = startNodeOf(w); } catch { return { ok: false, reason: 'The follow-ups have an error. Open them in the flow builder and save again.' }; }
  if (!(start.config as any).event?.enabled) return { ok: false, reason: 'The event link is not switched on (in the "After the call" step).' };
  return startRun(w, body, 'event', { startNodeId: start.id });
}

/** Email unsubscribe link (signed per account and address). */
/** True when an unsubscribe link carries a signature this platform made for that account and address. */
export function unsubscribeLinkValid(userId: unknown, email: unknown, signature: unknown): boolean {
  const u = String(userId || ''); const e = String(email || '').trim().toLowerCase(); const s = String(signature || '').toLowerCase();
  // Only 32 hex characters can match; anything else (empty, edited, odd characters) is refused before comparing.
  if (!u || !e || !/^[0-9a-f]{32}$/.test(s)) return false;
  return crypto.timingSafeEqual(Buffer.from(unsubscribeSignature(u, e)), Buffer.from(s));
}

export async function unsubscribe(userId: unknown, email: unknown, signature: unknown): Promise<boolean> {
  if (!unsubscribeLinkValid(userId, email, signature)) return false;
  const u = String(userId); const e = String(email).trim().toLowerCase();
  await prisma.workflowOptOut.upsert({
    where: { userId_channel_address: { userId: u, channel: 'email', address: e } },
    create: { userId: u, channel: 'email', address: e, source: 'email_unsubscribe' },
    update: {},
  }).catch(() => {});
  return true;
}

export async function addOptOut(userId: string, body: { channel?: unknown; address?: unknown }) {
  const channel = String(body.channel || '');
  if (!['call', 'email', 'whatsapp', 'all'].includes(channel)) throw new AppError(400, 'INVALID_CHANNEL', 'Choose call, email, WhatsApp or all.');
  const c = contactKeyOf(String(body.address || ''), String(body.address || ''));
  if (!c) throw new AppError(400, 'INVALID_ADDRESS', 'Enter a valid phone number or email.');
  await prisma.workflowOptOut.upsert({
    where: { userId_channel_address: { userId, channel, address: c.key } },
    create: { userId, channel, address: c.key, source: 'dashboard' }, update: {},
  });
  return { channel, address: c.key };
}

// ─── Runs and activity ──────────────────────────────────────────────────────

/** The follow-ups row of the agent named in the query, or null when there is none yet. */
async function scopeOf(userId: string, agentId: unknown): Promise<string | null> {
  const agent = await agentOf(userId, agentId);
  const w = await rowOf(userId, agent.id);
  return w ? w.id : null;
}

export async function listRuns(userId: string, q: { agentId?: unknown; status?: unknown; limit?: unknown; before?: unknown }) {
  const workflowId = await scopeOf(userId, q.agentId);
  if (!workflowId) return [];
  const limit = Math.min(100, Math.max(1, Number(q.limit) || 50));
  const status = typeof q.status === 'string' && ['pending', 'waiting', 'running', 'done', 'stopped', 'failed'].includes(q.status) ? q.status : undefined;
  const before = q.before ? new Date(String(q.before)) : null;
  return prisma.workflowRun.findMany({
    where: { userId, workflowId, ...(status ? { status } : {}), ...(before && !isNaN(before.getTime()) ? { createdAt: { lt: before } } : {}) },
    orderBy: { createdAt: 'desc' }, take: limit,
    select: { id: true, contactKey: true, name: true, phone: true, email: true, status: true, nodeId: true, nextRunAt: true, triggerType: true, outcome: true, lastError: true, createdAt: true, updatedAt: true, parentRunId: true },
  });
}

export async function listEvents(userId: string, q: { agentId?: unknown; runId?: unknown; limit?: unknown; before?: unknown }) {
  const workflowId = await scopeOf(userId, q.agentId);
  if (!workflowId) return [];
  const limit = Math.min(200, Math.max(1, Number(q.limit) || 100));
  const before = q.before ? new Date(String(q.before)) : null;
  return prisma.workflowEvent.findMany({
    where: { userId, workflowId, ...(typeof q.runId === 'string' && q.runId ? { runId: q.runId } : {}), ...(before && !isNaN(before.getTime()) ? { createdAt: { lt: before } } : {}) },
    orderBy: { createdAt: 'desc' }, take: limit,
    select: { id: true, runId: true, nodeId: true, kind: true, status: true, channel: true, message: true, createdAt: true },
  });
}

export async function stopRun(userId: string, runId: string): Promise<boolean> {
  const r = await prisma.workflowRun.updateMany({ where: { id: runId, userId, status: { in: ACTIVE_STATUSES } }, data: { status: 'stopped', outcome: 'stopped_by_business', nextRunAt: null, completedAt: new Date(), lockedBy: null, lockedAt: null } });
  if (r.count) {
    const run = await prisma.workflowRun.findFirst({ where: { id: runId, userId }, select: { workflowId: true, contactKey: true } });
    if (run) await prisma.workflowEvent.create({ data: { userId, workflowId: run.workflowId, runId, contactKey: run.contactKey, kind: 'end', message: 'Stopped by the business.' } });
  }
  return r.count > 0;
}

// ─── After-call start (run by the minute timer) ─────────────────────────────

function parseUserData(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try { const j = JSON.parse(raw); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; }
}

const firstText = (o: Record<string, unknown>, keys: string[]) => {
  for (const k of keys) if (typeof o[k] === 'string' && (o[k] as string).trim()) return (o[k] as string).trim();
  return '';
};

type ScanCall = { id: string; call_direction: string; from_phone_number: string | null; recipient_phone_number: string; user_data: string | null };

/**
 * After-call start: every call of an agent whose follow-ups are on (inbound, outbound or Batch, since
 * they were switched on, at most a day back) starts one run, which first waits for the call's outcome.
 * Calls the follow-ups placed themselves are skipped (no loops), and so are calls that failed before
 * connecting. Found by a scan, so the call pipeline itself is untouched.
 *
 * Each call is handled once: it gets a run, or (when it cannot start one: no usable number, or the
 * person is already in these follow-ups) a stopped "not started" record with the reason. The scan
 * only reads calls without either, so a busy agent's newest calls are never stuck behind older ones,
 * and a call skipped once never starts a late run hours afterwards.
 */
export async function startAfterCalls(now: Date = new Date()): Promise<number> {
  const rows = await prisma.workflow.findMany({ where: { status: 'active', agentId: { not: null } }, take: 500 });
  let started = 0;
  for (const w of rows) {
    let start;
    try { start = startNodeOf(w); } catch { continue; }
    const since = new Date(Math.max(w.activatedAt?.getTime() || 0, now.getTime() - 24 * 3600_000));
    const calls = await prisma.$queryRaw<ScanCall[]>`
      SELECT c."id", c."call_direction", c."from_phone_number", c."recipient_phone_number", c."user_data"
      FROM "calls" c
      WHERE c."user_id" = ${w.userId} AND c."agent_id" = ${w.agentId} AND c."status" <> 'failed' AND c."created_at" >= ${since}
        AND c."user_data" NOT LIKE '%"workflow_run_id"%'
        AND NOT EXISTS (SELECT 1 FROM "workflow_runs" r WHERE r."workflow_id" = ${w.id} AND r."dedupe_key" = 'after_call:' || c."id")
      ORDER BY c."created_at" ASC
      LIMIT 200`.catch((err: unknown) => {
      logger.warn('Follow-ups: call scan failed for one agent', { workflowId: w.id, error: String(err) });
      return [] as ScanCall[];
    });
    for (const c of calls) {
      const data = parseUserData(c.user_data);
      if (data.workflow_run_id) continue; // placed by follow-ups (also filtered above)
      const phone = c.call_direction === 'inbound' ? c.from_phone_number : c.recipient_phone_number;
      try {
        const res = await startRun(w, {
          phone: phone || '', email: firstText(data, ['email', 'email_address']), name: firstText(data, ['name', 'customer_name', 'contact_name', 'full_name']),
          vars: data, dedupeKey: c.id,
        }, 'after_call', { startNodeId: start.id, waitFor: { type: 'call', callId: c.id, startedAt: now.getTime() } });
        if (res.ok) started++;
        else if (res.reason !== DUPLICATE_REASON) await recordNotStarted(w, c.id, phone, res.reason, now);
      } catch (err) {
        logger.warn('Follow-ups: run not started after a call', { workflowId: w.id, callId: c.id, error: String(err) });
      }
    }
  }
  return started;
}

/** A call that could not start a run: kept as a stopped record (once), with the reason in the log. */
async function recordNotStarted(w: { id: string; userId: string }, callId: string, phone: string | null, reason: string, now: Date): Promise<void> {
  const contact = contactKeyOf(phone || '', '');
  const contactKey = contact?.key || `call:${callId}`;
  try {
    await prisma.workflowRun.create({
      data: {
        workflowId: w.id, userId: w.userId, contactKey, phone: contact?.phone || null, status: 'stopped', outcome: 'not_started',
        lastError: reason.slice(0, 300), triggerType: 'after_call', dedupeKey: `after_call:${callId}`, completedAt: now, nextRunAt: null,
      },
    });
    await prisma.workflowEvent.create({ data: { userId: w.userId, workflowId: w.id, contactKey, kind: 'trigger', status: 'skipped', message: `Not started after a call with ${contact?.key || 'an unknown number'}: ${reason}` } });
  } catch (err: any) {
    if (err?.code !== 'P2002') logger.warn('Follow-ups: could not record a call that did not start', { workflowId: w.id, callId, error: String(err) });
  }
}

let triggerTimer: NodeJS.Timeout | null = null;
let triggersBusy = false;

/** Starts the run engine and the minute timer that starts follow-ups after calls. */
export function startWorkflowTriggers(): void {
  startWorkflowEngine();
  if (triggerTimer) return;
  triggerTimer = setInterval(async () => {
    if (triggersBusy) return;
    triggersBusy = true;
    try {
      await startAfterCalls();
    } catch (err) {
      logger.warn('Follow-ups: call scan skipped', { error: String(err) });
    } finally { triggersBusy = false; }
  }, 60_000);
  triggerTimer.unref?.();
}

export function stopWorkflowTriggers(): void {
  stopWorkflowEngine();
  if (triggerTimer) clearInterval(triggerTimer);
  triggerTimer = null;
}
