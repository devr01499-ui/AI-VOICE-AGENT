import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { AppError } from '../types/errors';
import { WhatsAppService } from '../services/whatsapp/WhatsAppService';
import { emptyGraph, GraphError, parseGraph, parseRules, WfGraph, WfRules } from './types';
import { contactKeyOf, localParts } from './helpers';
import { loadConnection, readSheet, rowObject } from './connections';
import { startWorkflowEngine, stopWorkflowEngine, unsubscribeSignature, workflowPlanAllowed } from './WorkflowEngine';

/**
 * Workflows (docs/WORKFLOWS_DESIGN.md): saving the account's one workflow, switching it on and off,
 * and starting runs from each trigger (list, event, schedule, incoming call, test).
 */

export const ENTERPRISE_REQUIRED_MESSAGE = 'Workflows are part of the Enterprise plan. Upgrade to Enterprise to build and run one.';
export const MAX_IMPORT_ROWS = 2000;
const ACTIVE_STATUSES = ['pending', 'waiting', 'running'];

function enterpriseError(): AppError {
  return new AppError(403, 'ENTERPRISE_REQUIRED', ENTERPRISE_REQUIRED_MESSAGE);
}

async function ownerOf(userId: string) {
  return prisma.user.findUnique({ where: { id: userId }, select: { id: true, accountType: true, email: true, accountStatus: true, planExpiresAt: true } });
}

export async function assertEnterprise(userId: string): Promise<void> {
  if (!workflowPlanAllowed(await ownerOf(userId))) throw enterpriseError();
}

export type WorkflowView = {
  id: string | null; name: string; description: string; status: string; graph: WfGraph; rules: WfRules;
  version: number; hookTokenLast4: string | null; activatedAt: Date | null; updatedAt: Date | null;
  counts: { active: number; done: number; stopped: number; failed: number };
};

export async function getWorkflow(userId: string): Promise<{ allowed: boolean; workflow: WorkflowView }> {
  const allowed = workflowPlanAllowed(await ownerOf(userId));
  const w = await prisma.workflow.findUnique({ where: { userId } });
  if (!w) {
    return { allowed, workflow: { id: null, name: 'My workflow', description: '', status: 'draft', graph: emptyGraph(), rules: parseRules({}), version: 0, hookTokenLast4: null, activatedAt: null, updatedAt: null, counts: { active: 0, done: 0, stopped: 0, failed: 0 } } };
  }
  const grouped = await prisma.workflowRun.groupBy({ by: ['status'], where: { workflowId: w.id }, _count: { _all: true } });
  const n = (s: string[]) => grouped.filter((g) => s.includes(g.status)).reduce((a, g) => a + g._count._all, 0);
  let graph: WfGraph;
  try { graph = parseGraph(w.graph); } catch { graph = (w.graph as any) || emptyGraph(); }
  let rules: WfRules;
  try { rules = parseRules(w.rules); } catch { rules = parseRules({}); }
  return {
    allowed,
    workflow: {
      id: w.id, name: w.name, description: w.description, status: w.status, graph, rules, version: w.version,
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
    if (n.type === 'start' && c.incomingCall?.enabled) {
      if (!c.incomingCall.agentId) issues.push('Start: choose the agent that answers incoming calls.');
      else agentIds.add(c.incomingCall.agentId);
    }
    if (n.type === 'start' && c.schedule?.enabled) {
      if (!c.schedule.connectionId || !c.schedule.spreadsheetId || !c.schedule.sheet) issues.push('Start: a schedule needs a Google Sheet (connection, sheet id and tab) to know whom to contact.');
      else connections.set(c.schedule.connectionId, 'google_sheets');
    }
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
  if (err instanceof GraphError) throw new AppError(400, 'INVALID_WORKFLOW', err.issues.join(' '));
  throw err;
}

export async function saveWorkflow(userId: string, input: { name?: unknown; description?: unknown; graph?: unknown; rules?: unknown }): Promise<WorkflowView> {
  await assertEnterprise(userId);
  const name = String(input.name ?? '').trim().slice(0, 80) || 'My workflow';
  const description = String(input.description ?? '').slice(0, 8000);
  let graph: WfGraph;
  let rules: WfRules;
  try {
    graph = parseGraph(input.graph ?? emptyGraph());
    rules = parseRules(input.rules ?? {});
    await checkReferences(userId, graph);
  } catch (err) { graphErrorToApp(err); }
  await prisma.workflow.upsert({
    where: { userId },
    create: { userId, name, description, graph: graph as any, rules: rules as any },
    update: { name, description, graph: graph as any, rules: rules as any, version: { increment: 1 } },
  });
  return (await getWorkflow(userId)).workflow;
}

export async function setWorkflowStatus(userId: string, status: unknown): Promise<WorkflowView> {
  if (status !== 'active' && status !== 'paused') throw new AppError(400, 'INVALID_STATUS', 'Choose on or off.');
  const w = await prisma.workflow.findUnique({ where: { userId } });
  if (!w) throw new AppError(404, 'NOT_FOUND', 'Save the workflow first.');
  if (status === 'active') {
    await assertEnterprise(userId);
    try {
      const graph = parseGraph(w.graph);
      parseRules(w.rules);
      await checkReferences(userId, graph);
      if (graph.nodes.length < 2 || !graph.edges.length) throw new GraphError(['Add at least one step after Start before switching the workflow on.']);
    } catch (err) { graphErrorToApp(err); }
  }
  await prisma.workflow.update({ where: { id: w.id }, data: { status, ...(status === 'active' ? { activatedAt: new Date() } : {}) } });
  await prisma.workflowEvent.create({ data: { userId, workflowId: w.id, kind: 'trigger', message: status === 'active' ? 'Workflow switched on.' : 'Workflow switched off: runs wait where they are.' } });
  return (await getWorkflow(userId)).workflow;
}

/** Deletes the account's workflow and its runs and log (it can then build a new one). Connections stay. */
export async function deleteWorkflow(userId: string): Promise<boolean> {
  const w = await prisma.workflow.findUnique({ where: { userId }, select: { id: true } });
  if (!w) return false;
  await prisma.workflowEvent.deleteMany({ where: { userId, workflowId: w.id } });
  await prisma.workflow.delete({ where: { id: w.id } });
  return true;
}

// ─── Event trigger token ────────────────────────────────────────────────────

const hashToken = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

/** A new secret for the event URL, shown once. The old one stops working. */
export async function rotateHookToken(userId: string): Promise<{ token: string }> {
  await assertEnterprise(userId);
  const w = await prisma.workflow.findUnique({ where: { userId }, select: { id: true } });
  if (!w) throw new AppError(404, 'NOT_FOUND', 'Save the workflow first.');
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

function cleanVars(raw: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 50)) {
    const key = String(k).trim().replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40);
    if (!key || ['call', 'row', 'phone', 'email', 'name'].includes(key)) continue;
    if (typeof v === 'number' || typeof v === 'boolean') out[key] = v;
    else if (v !== null && v !== undefined) out[key] = String(v).slice(0, 1000);
  }
  return out;
}

/**
 * Starts one person on the workflow. A person already in an active run of this workflow is not
 * started twice (except test runs). `dedupeKey` lets a caller (event, schedule) retry safely.
 */
export async function startRun(
  workflow: { id: string; userId: string },
  input: StartInput,
  triggerType: 'list' | 'event' | 'schedule' | 'incoming_call' | 'test',
  extra: { startNodeId?: string; waitFor?: Record<string, unknown> } = {},
): Promise<StartResult> {
  const contact = contactKeyOf(input.phone as string, input.email as string);
  if (!contact) return { ok: false, reason: 'No valid phone number or email.' };
  if (triggerType !== 'test') {
    const busy = await prisma.workflowRun.findFirst({ where: { workflowId: workflow.id, contactKey: contact.key, status: { in: ACTIVE_STATUSES } }, select: { id: true } });
    if (busy) return { ok: false, reason: 'Already in the workflow.' };
  }
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 100) : '';
  const vars = { ...cleanVars(input.vars), name, phone: contact.phone || '', email: contact.email || '' };
  if (input.whatsappOptIn === true && contact.phone) {
    const source = String(input.optInSource || '').trim().slice(0, 300);
    if (!source) return { ok: false, reason: 'WhatsApp opt-in needs a source (where the person agreed).' };
    await WhatsAppService.recordAttestedOptIn(workflow.userId, contact.phone, `Business confirmed opt-in when adding the person to a workflow (${triggerType}): ${source}`);
  }
  const dedupeKey = typeof input.dedupeKey === 'string' && input.dedupeKey.trim() ? `${triggerType}:${input.dedupeKey.trim().slice(0, 150)}` : null;
  if (dedupeKey && await prisma.workflowRun.findFirst({ where: { workflowId: workflow.id, dedupeKey }, select: { id: true } })) {
    return { ok: false, reason: 'Already started (same reference).' };
  }
  try {
    const run = await prisma.workflowRun.create({
      data: {
        workflowId: workflow.id, userId: workflow.userId, contactKey: contact.key, phone: contact.phone, email: contact.email,
        name: name || null, vars: vars as any, status: 'pending', nodeId: extra.startNodeId || null, nextRunAt: new Date(),
        waitFor: (extra.waitFor as any) ?? undefined, triggerType, dedupeKey,
      },
    });
    await prisma.workflowEvent.create({ data: { userId: workflow.userId, workflowId: workflow.id, runId: run.id, contactKey: contact.key, kind: 'trigger', message: `Started (${triggerType.replace('_', ' ')}) for ${name || contact.key}.` } });
    return { ok: true, runId: run.id };
  } catch (err: any) {
    if (err?.code === 'P2002') return { ok: false, reason: 'Already started (same reference).' };
    throw err;
  }
}

async function activeWorkflowOf(userId: string) {
  await assertEnterprise(userId);
  const w = await prisma.workflow.findUnique({ where: { userId } });
  if (!w) throw new AppError(404, 'NOT_FOUND', 'Save the workflow first.');
  return w;
}

function startOptions(w: { graph: unknown }): any {
  const graph = parseGraph(w.graph);
  return graph.nodes.find((n) => n.type === 'start')!.config;
}

/** The business adds people (CSV parsed in the browser). The workflow must be on, with Contact list enabled. */
export async function importList(userId: string, body: { rows?: unknown; whatsappOptIn?: unknown; optInSource?: unknown }) {
  const w = await activeWorkflowOf(userId);
  if (w.status !== 'active') throw new AppError(409, 'WORKFLOW_OFF', 'Switch the workflow on first.');
  if (!startOptions(w).list?.enabled) throw new AppError(409, 'TRIGGER_OFF', 'Turn on "Contact list" in the Start step first.');
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (!rows.length) throw new AppError(400, 'NO_ROWS', 'Add at least one person.');
  if (rows.length > MAX_IMPORT_ROWS) throw new AppError(400, 'TOO_MANY_ROWS', `Up to ${MAX_IMPORT_ROWS} people per upload.`);
  let started = 0;
  const skipped: Array<{ row: number; reason: string }> = [];
  for (let i = 0; i < rows.length; i++) {
    const r: any = rows[i] || {};
    const res = await startRun(w, { phone: r.phone, email: r.email, name: r.name, vars: r.vars, dedupeKey: r.reference, whatsappOptIn: body.whatsappOptIn === true, optInSource: body.optInSource }, 'list');
    if (res.ok) started++; else skipped.push({ row: i + 1, reason: res.reason });
  }
  return { started, skipped: skipped.slice(0, 200), skippedCount: skipped.length };
}

/**
 * A test run for the business's own number/email: it moves even while the workflow is off (the
 * engine claims test runs of paused workflows), so live triggers stay off during testing.
 */
export async function testRun(userId: string, body: StartInput) {
  const w = await activeWorkflowOf(userId);
  try {
    const graph = parseGraph(w.graph);
    await checkReferences(userId, graph);
    if (graph.nodes.length < 2 || !graph.edges.length) throw new GraphError(['Add at least one step after Start before testing.']);
  } catch (err) { graphErrorToApp(err); }
  const res = await startRun(w, body, 'test');
  if (!res.ok) throw new AppError(400, 'NOT_STARTED', res.reason);
  return res;
}

/** Event trigger: POST from the customer's own system with the workflow's secret. */
export async function handleHook(token: string, body: StartInput): Promise<StartResult> {
  if (!/^wfh_[A-Za-z0-9_-]{20,60}$/.test(token)) return { ok: false, reason: 'unauthorized' };
  const w = await prisma.workflow.findFirst({ where: { hookTokenHash: hashToken(token) } });
  if (!w || !w.hookTokenHash || !crypto.timingSafeEqual(Buffer.from(w.hookTokenHash), Buffer.from(hashToken(token)))) return { ok: false, reason: 'unauthorized' };
  if (!workflowPlanAllowed(await ownerOf(w.userId))) return { ok: false, reason: 'Workflows need an active Enterprise plan.' };
  if (w.status !== 'active') return { ok: false, reason: 'The workflow is switched off.' };
  if (!startOptions(w).event?.enabled) return { ok: false, reason: 'Events are not enabled in the Start step.' };
  return startRun(w, body, 'event');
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

export async function listRuns(userId: string, q: { status?: unknown; limit?: unknown; before?: unknown }) {
  const limit = Math.min(100, Math.max(1, Number(q.limit) || 50));
  const status = typeof q.status === 'string' && ['pending', 'waiting', 'running', 'done', 'stopped', 'failed'].includes(q.status) ? q.status : undefined;
  const before = q.before ? new Date(String(q.before)) : null;
  const rows = await prisma.workflowRun.findMany({
    where: { userId, ...(status ? { status } : {}), ...(before && !isNaN(before.getTime()) ? { createdAt: { lt: before } } : {}) },
    orderBy: { createdAt: 'desc' }, take: limit,
    select: { id: true, contactKey: true, name: true, phone: true, email: true, status: true, nodeId: true, nextRunAt: true, triggerType: true, outcome: true, lastError: true, createdAt: true, updatedAt: true, parentRunId: true },
  });
  return rows;
}

export async function listEvents(userId: string, q: { runId?: unknown; limit?: unknown; before?: unknown }) {
  const limit = Math.min(200, Math.max(1, Number(q.limit) || 100));
  const before = q.before ? new Date(String(q.before)) : null;
  return prisma.workflowEvent.findMany({
    where: { userId, ...(typeof q.runId === 'string' && q.runId ? { runId: q.runId } : {}), ...(before && !isNaN(before.getTime()) ? { createdAt: { lt: before } } : {}) },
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

// ─── Schedule and incoming-call triggers (run by the engine timer) ───────────

/**
 * Scheduled start: on the chosen days at the chosen local time, every row of the chosen Google Sheet
 * (optionally only rows where a column equals a value) is started. Once per local day.
 */
export async function runSchedules(now: Date = new Date()): Promise<number> {
  const workflows = await prisma.workflow.findMany({ where: { status: 'active' }, take: 500 });
  let started = 0;
  for (const w of workflows) {
    let startedHere = 0;
    try {
      const start = startOptions(w);
      const s = start.schedule;
      if (!s?.enabled || !s.connectionId || !s.spreadsheetId || !s.sheet) continue;
      const rules = parseRules(w.rules);
      const p = localParts(now, rules.timezone);
      const [hh, mm] = String(s.time).split(':').map(Number);
      if (!s.days.includes(p.weekday) || p.minutes < hh * 60 + mm) continue;
      const today = `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
      if (w.lastScheduleAt) {
        const last = localParts(w.lastScheduleAt, rules.timezone);
        if (last.year === p.year && last.month === p.month && last.day === p.day) continue;
      }
      if (!workflowPlanAllowed(await ownerOf(w.userId))) continue;
      await prisma.workflow.update({ where: { id: w.id }, data: { lastScheduleAt: now } });
      const c = await loadConnection(w.userId, s.connectionId, 'google_sheets');
      const { headers, rows } = await readSheet(c, s.spreadsheetId, s.sheet);
      const fc = s.filterColumn ? headers.findIndex((h: string) => h.trim().toLowerCase() === String(s.filterColumn).trim().toLowerCase()) : -1;
      for (const r of rows.slice(0, MAX_IMPORT_ROWS)) {
        if (fc >= 0 && String(r[fc] ?? '').trim().toLowerCase() !== String(s.filterValue ?? '').trim().toLowerCase()) continue;
        const o = rowObject(headers, r);
        const pick = (...names: string[]) => { const k = Object.keys(o).find((x) => names.includes(x.trim().toLowerCase())); return k ? o[k] : ''; };
        const res = await startRun(w, { phone: pick('phone', 'mobile', 'phone number', 'number'), email: pick('email', 'email address'), name: pick('name', 'full name'), vars: o, dedupeKey: `${today}:${pick('phone', 'mobile', 'phone number', 'number') || pick('email', 'email address')}` }, 'schedule');
        if (res.ok) { started++; startedHere++; }
      }
      await prisma.workflowEvent.create({ data: { userId: w.userId, workflowId: w.id, kind: 'trigger', message: `Schedule ran: ${startedHere} started.` } });
    } catch (err: any) {
      await prisma.workflowEvent.create({ data: { userId: w.userId, workflowId: w.id, kind: 'error', status: 'failed', message: `Schedule could not read the sheet: ${String(err?.message || err).slice(0, 300)}` } }).catch(() => {});
      logger.warn('Workflow: schedule failed', { workflowId: w.id, error: String(err?.message || err) });
    }
  }
  return started;
}

/**
 * Incoming-call start: calls answered by the agent chosen in Start (since the workflow was switched on)
 * each start one run, which first waits for the call's outcome. Found by a scan, so the call
 * pipeline itself is untouched; the dedupe key makes the scan safe to repeat.
 */
export async function startFromIncomingCalls(now: Date = new Date()): Promise<number> {
  const workflows = await prisma.workflow.findMany({ where: { status: 'active' }, take: 500 });
  let started = 0;
  for (const w of workflows) {
    let start: any;
    try { start = startOptions(w); } catch { continue; }
    const agentId = start.incomingCall?.enabled ? start.incomingCall.agentId : null;
    if (!agentId) continue;
    const since = new Date(Math.max(w.activatedAt?.getTime() || 0, now.getTime() - 24 * 3600_000));
    const calls = await prisma.call.findMany({
      where: { userId: w.userId, agentId, callDirection: 'inbound', status: { not: 'failed' }, createdAt: { gte: since } },
      select: { id: true, fromPhoneNumber: true }, orderBy: { createdAt: 'asc' }, take: 200,
    }).catch(() => [] as Array<{ id: string; fromPhoneNumber: string | null }>);
    if (!calls.length) continue;
    const seen = await prisma.workflowRun.findMany({ where: { workflowId: w.id, dedupeKey: { in: calls.map((c) => `incoming_call:${c.id}`) } }, select: { dedupeKey: true } });
    const done = new Set(seen.map((s) => s.dedupeKey));
    const startNode = parseGraph(w.graph).nodes.find((n) => n.type === 'start')!;
    for (const c of calls) {
      if (done.has(`incoming_call:${c.id}`) || !c.fromPhoneNumber) continue;
      const contact = contactKeyOf(c.fromPhoneNumber);
      if (!contact) continue;
      const res = await prisma.workflowRun.create({
        data: {
          workflowId: w.id, userId: w.userId, contactKey: contact.key, phone: contact.phone,
          vars: { phone: contact.phone || '', name: '', email: '' } as any, status: 'pending', nodeId: startNode.id,
          nextRunAt: now, waitFor: { type: 'call', callId: c.id, startedAt: now.getTime() } as any, triggerType: 'incoming_call', dedupeKey: `incoming_call:${c.id}`,
        },
      }).catch((err: any) => { if (err?.code === 'P2002') return null; throw err; });
      if (res) {
        started++;
        await prisma.workflowEvent.create({ data: { userId: w.userId, workflowId: w.id, runId: res.id, contactKey: res.contactKey, kind: 'trigger', message: `Started by an incoming call from ${contact.key}.` } });
      }
    }
  }
  return started;
}

let triggerTimer: NodeJS.Timeout | null = null;
let triggersBusy = false;

/** Starts the run engine and the minute timer for schedule and incoming-call starts. */
export function startWorkflowTriggers(): void {
  startWorkflowEngine();
  if (triggerTimer) return;
  triggerTimer = setInterval(async () => {
    if (triggersBusy) return;
    triggersBusy = true;
    try {
      await startFromIncomingCalls();
      await runSchedules();
    } catch (err) {
      logger.warn('Workflow: trigger scan skipped', { error: String(err) });
    } finally { triggersBusy = false; }
  }, 60_000);
  triggerTimer.unref?.();
}

export function stopWorkflowTriggers(): void {
  stopWorkflowEngine();
  if (triggerTimer) clearInterval(triggerTimer);
  triggerTimer = null;
}
