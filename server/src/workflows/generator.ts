import { prisma } from '../lib/prisma';
import { AppError } from '../types/errors';
import { GraphError, MAX_EDGES, MAX_NODES, NODE_BRANCHES, NODE_CONFIGS, NODE_TYPES, NodeType, parseGraph, parseRules, WfRules } from './types';

/**
 * Follow-up building help (docs/WORKFLOWS_DESIGN.md):
 *  - toDraft: turns a graph proposed by the AI assistant (flowAssistant.ts) or a template into a
 *    draft, keeping every valid setting and listing what is still missing.
 *  - templates: ready "After the call" follow-ups for real estate, loan collections and HR.
 * A draft may be incomplete (no app connection chosen yet); `issues` says what is still missing.
 */

export type DraftNode = { id: string; type: NodeType; label: string; config: Record<string, unknown>; position: { x: number; y: number } };
export type DraftEdge = { id: string; from: string; to: string; branch: string };
export type Draft = { name: string; description: string; graph: { nodes: DraftNode[]; edges: DraftEdge[] }; rules: WfRules; issues: string[]; notes: string[] };

const COLLECTIONS_WORDS = /\b(collection|collections|recover|recovery|overdue|emi|loan|debt|dues|outstanding|repay|borrower|npa)\b/i;

/** Collections follow RBI's fair-practice hours (08:00–19:00) and plain-language conduct rules. */
function applyCollectionsRules(rules: WfRules): WfRules {
  const start = rules.callWindow.start < '08:00' ? '08:00' : rules.callWindow.start;
  const end = rules.callWindow.end > '19:00' ? '19:00' : rules.callWindow.end;
  const must = [
    'Speak only to the borrower. Confirm who you are speaking to before mentioning any amount or loan.',
    'Never threaten, shame, or use abusive or misleading language.',
    'If the person disputes the amount or asks for a human, stop and tell them the team will call back.',
  ];
  const instructions = [...rules.instructions];
  for (const m of must) if (!instructions.includes(m) && instructions.length < 20) instructions.push(m);
  return { ...rules, callWindow: { ...rules.callWindow, start: start < end ? start : '08:00', end: start < end ? end : '19:00' }, instructions };
}

const cleanId = (v: unknown, fallback: string) => {
  const s = String(v ?? '').trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
  return s || fallback;
};

/** Steps laid out left to right by distance from Start. */
function layout(nodes: DraftNode[], edges: DraftEdge[]): void {
  const start = nodes.find((n) => n.type === 'start');
  const depth = new Map<string, number>();
  if (start) {
    depth.set(start.id, 0);
    const queue = [start.id];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const e of edges) if (e.from === cur && !depth.has(e.to)) { depth.set(e.to, depth.get(cur)! + 1); queue.push(e.to); }
    }
  }
  const perLevel = new Map<number, number>();
  let maxDepth = Math.max(0, ...depth.values());
  for (const n of nodes) {
    const d = depth.has(n.id) ? depth.get(n.id)! : ++maxDepth;
    const row = perLevel.get(d) || 0;
    perLevel.set(d, row + 1);
    n.position = { x: d * 300, y: row * 160 };
  }
}

/**
 * Turns anything shaped like a workflow into a draft: unknown step types and broken links are
 * dropped (and reported), each step's settings keep what is valid, and checks that need the
 * business (which agent, which connection) are listed in `issues` instead of failing.
 */
export function toDraft(input: any, extra: { name?: string; description?: string; rules?: unknown; notes?: string[] } = {}): Draft {
  const issues: string[] = [];
  const nodes: DraftNode[] = [];
  const ids = new Set<string>();
  const rawNodes = Array.isArray(input?.nodes) ? input.nodes.slice(0, MAX_NODES) : [];
  for (let i = 0; i < rawNodes.length; i++) {
    const n = rawNodes[i] || {};
    const type = String(n.type || '') as NodeType;
    if (!NODE_TYPES.includes(type)) { issues.push(`Removed a step of unknown kind "${String(n.type).slice(0, 30)}".`); continue; }
    let id = cleanId(n.id, `${type}_${i + 1}`);
    while (ids.has(id)) id = `${id}_${i + 1}`;
    ids.add(id);
    const label = String(n.label || type).trim().slice(0, 80) || type;
    const schema: any = NODE_CONFIGS[type];
    const cfgIn = n.config && typeof n.config === 'object' ? n.config : {};
    const full = schema.safeParse(cfgIn);
    let config: Record<string, unknown>;
    if (full.success) config = full.data;
    else {
      // Keep every setting that is valid on its own; drop only the ones that are not.
      const copy: Record<string, unknown> = { ...cfgIn };
      config = {};
      for (let round = 0; round < 12 && typeof schema.partial === 'function'; round++) {
        const partial = schema.partial().safeParse(copy);
        if (partial.success) { config = { ...partial.data }; break; }
        const bad = new Set<string>(partial.error.issues.map((x: any) => String(x.path[0] ?? '')));
        if (!bad.size || bad.has('')) break;
        for (const k of bad) delete copy[k];
      }
      const missing = full.error.issues.map((x: any) => x.path.join('.')).filter(Boolean);
      issues.push(`"${label}": ${missing.length ? `fill in ${[...new Set(missing)].slice(0, 3).join(', ')}` : 'check the settings'}.`);
    }
    nodes.push({ id, type, label, config, position: { x: 0, y: 0 } });
  }
  if (!nodes.some((n) => n.type === 'start')) {
    nodes.unshift({ id: 'start', type: 'start', label: 'Start', config: NODE_CONFIGS.start.parse({}) as any, position: { x: 0, y: 0 } });
  }
  while (nodes.filter((n) => n.type === 'start').length > 1) {
    const extraStart = nodes.findIndex((n, i) => n.type === 'start' && i > 0);
    nodes.splice(extraStart, 1);
    issues.push('Only one "After the call" step is allowed: the extra one was removed.');
  }
  const edges: DraftEdge[] = [];
  const rawEdges = Array.isArray(input?.edges) ? input.edges.slice(0, MAX_EDGES) : [];
  for (const e of rawEdges) {
    const from = nodes.find((n) => n.id === cleanId(e?.from, ''));
    const to = nodes.find((n) => n.id === cleanId(e?.to, ''));
    if (!from || !to || to.type === 'start' || from.type === 'end' || from.id === to.id) continue;
    const allowed = new Set(['next', ...NODE_BRANCHES[from.type], ...(from.type === 'decide' ? ((from.config.options as string[]) || []) : [])]);
    let branch = String(e?.branch || 'next').trim().slice(0, 40) || 'next';
    if (!allowed.has(branch)) branch = 'next';
    if (edges.some((x) => x.from === from.id && x.to === to.id && x.branch === branch)) continue;
    edges.push({ id: `e_${from.id}_${to.id}_${branch}`.slice(0, 64), from: from.id, to: to.id, branch });
  }
  layout(nodes, edges);

  let rules: WfRules;
  try { rules = parseRules(extra.rules ?? {}); } catch (err) {
    rules = parseRules({});
    if (err instanceof GraphError) issues.push(`Rules reset to the safe defaults (${err.issues[0]}).`);
  }
  const text = `${extra.name || ''} ${extra.description || ''}`;
  if (COLLECTIONS_WORDS.test(text)) rules = applyCollectionsRules(rules);

  try { parseGraph({ nodes, edges }); } catch (err) {
    if (err instanceof GraphError) for (const i of err.issues) if (!issues.includes(i)) issues.push(i);
  }
  return {
    name: String(extra.name || 'My workflow').trim().slice(0, 80) || 'My workflow',
    description: String(extra.description || '').slice(0, 8000),
    graph: { nodes, edges }, rules, issues: issues.slice(0, 30), notes: (extra.notes || []).slice(0, 10),
  };
}

// ─── Templates ───────────────────────────────────────────────────────────────

const n = (id: string, type: NodeType, label: string, config: Record<string, unknown> = {}) => ({ id, type, label, config });
const e = (from: string, to: string, branch = 'next') => ({ from, to, branch });

export const TEMPLATE_IDS = ['real_estate', 'collections', 'hr'] as const;

/**
 * Ready follow-ups for the agent being edited: they start after each of its calls ("answered" /
 * "not answered"), and every call step uses that same agent.
 */
export async function templateDraft(userId: string, templateId: string, agentIdInput: unknown): Promise<Draft> {
  const id = typeof agentIdInput === 'string' ? agentIdInput.trim() : '';
  const agent = id ? await prisma.agent.findFirst({ where: { id, userId }, select: { id: true } }) : null;
  if (!agent) throw new AppError(404, 'AGENT_NOT_FOUND', 'Agent not found. Save the agent first.');
  const agentId = agent.id;
  if (templateId === 'real_estate') {
    return toDraft({
      nodes: [
        n('start', 'start', 'After the call'),
        n('interest', 'decide', 'Interested?', { mode: 'ai', question: 'From the call summary, is the person interested in this or a similar property?', options: ['interested', 'not_interested'] }),
        n('details', 'whatsapp', 'Send property details', { templateName: 'property_details', language: 'en', variables: ['{{name}}', '{{property_name}}', '{{brochure_link}}', '{{location_link}}'] }),
        n('team', 'notify', 'Tell the sales team', { message: 'Interested lead {{name}} ({{phone}}): {{call.summary}}' }),
        n('wait2d', 'wait', 'Wait 2 days', { mode: 'duration', minutes: 2880 }),
        n('followup', 'call', 'Follow-up call', { agentId, goal: 'Ask {{name}} if they saw the details of {{property_name}}, answer questions, confirm the site visit, and mention other matching properties if this one does not suit.' }),
        n('missed', 'whatsapp', 'Missed-call message', { templateName: 'missed_call_followup', language: 'en', variables: ['{{name}}', '{{property_name}}'] }),
        n('wait1d', 'wait', 'Wait 1 day', { mode: 'duration', minutes: 1440 }),
        n('retry', 'call', 'Call again', { agentId, goal: 'Second attempt: introduce yourself, mention the enquiry about {{property_name}} and offer a site visit.' }),
        n('done', 'end', 'Done', { outcome: 'followed_up' }),
        n('closed', 'end', 'Not interested', { outcome: 'not_interested' }),
      ],
      edges: [
        e('start', 'interest', 'answered'), e('start', 'missed', 'not_answered'),
        e('interest', 'details', 'interested'), e('interest', 'team', 'interested'), e('interest', 'closed', 'not_interested'), e('interest', 'closed', 'other'),
        e('details', 'wait2d'), e('details', 'wait2d', 'failed'), e('wait2d', 'followup', 'done'), e('followup', 'done', 'answered'), e('followup', 'done', 'not_answered'),
        e('missed', 'wait1d'), e('missed', 'wait1d', 'failed'), e('wait1d', 'retry', 'done'), e('retry', 'interest', 'answered'), e('retry', 'closed', 'not_answered'),
      ],
    }, {
      name: 'Real estate: after the enquiry call',
      description: 'After each call: interested people get the property details on WhatsApp and the sales team is told, with a follow-up call two days later; people who did not answer get a WhatsApp and one more call the next day.',
      rules: { maxCallsPerPersonPerDay: 2, instructions: ['Never promise prices, discounts or possession dates that are not in the property details.'] },
      notes: ['Batch calls of this agent should carry the columns name, property_name, brochure_link and location_link.', 'Get the WhatsApp templates property_details and missed_call_followup approved by Meta first. Photos, videos and the map location go in as links.'],
    });
  }
  if (templateId === 'collections') {
    return toDraft({
      nodes: [
        n('start', 'start', 'After the reminder call'),
        n('outcome', 'decide', 'What did they say?', { mode: 'ai', question: 'From the call summary: did the person promise to pay, dispute the amount, or refuse?', options: ['promised', 'dispute', 'refused'] }),
        n('link', 'payment_link', 'Create payment link', { connectionId: '', amount: '{{amount_due}}', description: 'Payment for {{loan_id}}', expireDays: 7, reference: '{{loan_id}}' }),
        n('remind', 'whatsapp', 'Send the payment link', { templateName: 'payment_reminder', language: 'en', variables: ['{{name}}', '{{amount_due}}', '{{due_date}}', '{{payment_link_url}}'] }),
        n('paid1', 'wait', 'Wait for payment (2 days)', { mode: 'until', event: 'payment_paid', timeoutMinutes: 2880 }),
        n('again', 'call', 'Call again', { agentId, goal: 'Confirm you are speaking to {{name}} before mentioning anything else. Then politely remind them that {{amount_due}} for {{loan_id}} is still open and that the payment link was sent on WhatsApp. Never threaten or pressure.', maxDurationSec: 600 }),
        n('paid2', 'wait', 'Wait for payment (3 days)', { mode: 'until', event: 'payment_paid', timeoutMinutes: 4320 }),
        n('human', 'notify', 'Pass to the team', { message: 'Needs a person: {{name}} ({{loan_id}}, {{amount_due}}). {{call.summary}}' }),
        n('thanks', 'notify', 'Paid', { message: '{{name}} paid {{amount_due}} for {{loan_id}}.' }),
        n('paid', 'end', 'Paid', { outcome: 'paid' }),
        n('escalated', 'end', 'With the team', { outcome: 'escalated' }),
      ],
      edges: [
        e('start', 'outcome', 'answered'), e('start', 'link', 'not_answered'),
        e('outcome', 'link', 'promised'), e('outcome', 'human', 'dispute'), e('outcome', 'human', 'refused'), e('outcome', 'human', 'other'),
        e('link', 'remind'), e('link', 'human', 'failed'), e('remind', 'paid1'), e('remind', 'human', 'failed'),
        e('paid1', 'thanks', 'done'), e('paid1', 'again', 'timeout'),
        e('again', 'paid2', 'answered'), e('again', 'human', 'not_answered'),
        e('paid2', 'thanks', 'done'), e('paid2', 'human', 'timeout'),
        e('thanks', 'paid'), e('human', 'escalated'),
      ],
    }, {
      name: 'Collections: after the reminder call',
      description: 'After each reminder call: people who promise to pay, or did not answer, get their own payment link on WhatsApp; unpaid after two days they get one more call; disputes and refusals go to the team.',
      rules: { callWindow: { start: '08:00', end: '19:00', days: [1, 2, 3, 4, 5, 6] }, maxCallsPerPersonPerDay: 1, maxActionsPerPersonPerDay: 4, stopWords: ['stop', 'do not call', 'wrong number'] },
      notes: ['Batch calls of this agent need the columns name, loan_id, amount_due and due_date. The amount always comes from your list.', 'Connect your own Razorpay account and get the WhatsApp template payment_reminder approved.', 'Calls run 08:00 to 19:00 only, and at most once a day per person (RBI fair-practice code).'],
    });
  }
  if (templateId === 'hr') {
    return toDraft({
      nodes: [
        n('start', 'start', 'After the candidate\'s call'),
        n('need', 'decide', 'What do they need?', { mode: 'ai', question: 'From the call summary: did the candidate ask for an application status update, to reschedule an interview, or something else?', options: ['status_update', 'reschedule'] }),
        n('lookup', 'sheets', 'Find the candidate', { connectionId: '', spreadsheetId: '', sheet: 'Candidates', action: 'lookup', matchColumn: 'Phone', matchValue: '{{phone}}' }),
        n('status', 'whatsapp', 'Send status', { templateName: 'application_status', language: 'en', variables: ['{{row.Name}}', '{{row.Role}}', '{{row.Status}}'] }),
        n('reschedule', 'notify', 'Ask recruiter to reschedule', { message: 'Candidate {{phone}} asked to reschedule: {{call.summary}}' }),
        n('unknown', 'notify', 'Tell the recruiter', { message: 'Call from {{phone}} needs a recruiter: {{call.summary}}' }),
        n('done', 'end', 'Done', { outcome: 'answered' }),
        n('missed', 'end', 'Call not completed', { outcome: 'not_answered' }),
      ],
      edges: [
        e('start', 'need', 'answered'), e('start', 'missed', 'not_answered'),
        e('need', 'lookup', 'status_update'), e('need', 'reschedule', 'reschedule'), e('need', 'unknown', 'other'),
        e('lookup', 'status', 'found'), e('lookup', 'unknown', 'not_found'), e('lookup', 'unknown', 'failed'),
        e('status', 'done'), e('status', 'unknown', 'failed'), e('reschedule', 'done'), e('unknown', 'done'),
      ],
    }, {
      name: 'HR: after a candidate calls back',
      description: 'After a candidate\'s call: their application status goes out on WhatsApp from your candidate sheet, reschedule requests go to a recruiter, and anything else is passed on.',
      rules: { instructions: ['Never tell a candidate they are selected or rejected unless that is the status in the sheet.', 'Do not share salary details of other candidates or internal feedback.'] },
      notes: ['Tell the agent in its flow what candidates usually ask, and to collect the name and role they applied for.', 'Share your candidate Google Sheet (columns Name, Phone, Role, Status) with the service account of your Google Sheets connection.'],
    });
  }
  throw new AppError(404, 'NOT_FOUND', 'Unknown template.');
}
