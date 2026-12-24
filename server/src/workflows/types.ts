import { z } from 'zod';

/**
 * Workflows (docs/WORKFLOWS_DESIGN.md): the steps a customer can put in their one workflow, the links
 * between them, and the rules the workflow must follow. Everything the browser or the AI builder sends
 * is parsed here before it is stored, so the engine only ever sees a well-formed graph.
 */

export const MAX_NODES = 60;
export const MAX_EDGES = 120;
const TEXT = 4000;

const id = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, 'Use letters, numbers, - and _ only');
const label = z.string().trim().min(1).max(80);
const text = (max = TEXT) => z.string().max(max).default('');
const uuidLike = z.string().trim().min(1).max(64);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)');

/** Start: what can begin a person's run. Any mix of these (owner: "give users the flexibility"). */
export const StartConfig = z.object({
  incomingCall: z.object({ enabled: z.boolean().default(false), agentId: uuidLike.optional() }).default({ enabled: false }),
  list: z.object({ enabled: z.boolean().default(true) }).default({ enabled: true }),
  event: z.object({ enabled: z.boolean().default(false) }).default({ enabled: false }),
  schedule: z.object({
    enabled: z.boolean().default(false),
    days: z.array(z.number().int().min(0).max(6)).max(7).default([1, 2, 3, 4, 5]),
    time: hhmm.default('10:00'),
    // Who to start: rows of a Google Sheet, optionally only rows where a column equals a value.
    connectionId: uuidLike.optional(),
    spreadsheetId: z.string().trim().max(200).optional(),
    sheet: z.string().trim().max(100).optional(),
    filterColumn: z.string().trim().max(100).optional(),
    filterValue: z.string().trim().max(200).optional(),
  }).default({ enabled: false, days: [1, 2, 3, 4, 5], time: '10:00' }),
});

export const CallConfig = z.object({
  agentId: uuidLike,
  goal: text(2000), // what this call must achieve, in the business's words ({{variables}} allowed)
  maxDurationSec: z.number().int().min(30).max(1800).default(600),
});

export const WhatsAppConfig = z.object({
  templateName: z.string().trim().min(1).max(512),
  language: z.string().trim().max(20).optional(),
  variables: z.array(z.string().max(1000)).max(20).default([]), // {{variables}} allowed
});

export const EmailConfig = z.object({
  connectionId: uuidLike,
  subject: z.string().trim().min(1).max(300),
  body: z.string().min(1).max(TEXT),
});

export const PaymentLinkConfig = z.object({
  connectionId: uuidLike,
  amount: z.string().trim().min(1).max(100), // rupees; usually {{amount_due}} from the business's data
  description: z.string().trim().min(1).max(250),
  expireDays: z.number().int().min(1).max(30).default(7),
  reference: z.string().max(200).default(''), // e.g. {{loan_id}}
});

export const SheetsConfig = z.object({
  connectionId: uuidLike,
  spreadsheetId: z.string().trim().min(10).max(200),
  sheet: z.string().trim().min(1).max(100),
  action: z.enum(['lookup', 'append', 'update']),
  matchColumn: z.string().trim().max(100).default(''),
  matchValue: z.string().max(500).default(''),
  values: z.record(z.string().max(100), z.string().max(2000)).default({}),
});

export const HttpConfig = z.object({
  connectionId: uuidLike.optional(), // adds the saved key as a header
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('POST'),
  url: z.string().trim().min(8).max(2000),
  body: z.string().max(TEXT).default(''),
  saveAs: z.string().trim().max(40).regex(/^[A-Za-z0-9_]*$/).default('response'),
});

export const WaitConfig = z.object({
  mode: z.enum(['duration', 'until']).default('duration'),
  minutes: z.number().int().min(1).max(60 * 24 * 60).default(60 * 24),
  event: z.enum(['payment_paid', 'whatsapp_reply']).optional(),
  timeoutMinutes: z.number().int().min(5).max(60 * 24 * 60).default(60 * 24 * 3),
});

export const DecideConfig = z.object({
  mode: z.enum(['rule', 'ai']).default('rule'),
  variable: z.string().trim().max(120).default(''),
  op: z.enum(['eq', 'neq', 'contains', 'gt', 'lt', 'empty', 'not_empty']).default('eq'),
  value: z.string().max(500).default(''),
  question: z.string().max(1000).default(''),
  options: z.array(z.string().trim().min(1).max(40)).max(8).default([]),
});

export const NotifyConfig = z.object({ message: z.string().trim().min(1).max(1000) });
export const EndConfig = z.object({ outcome: z.string().trim().max(80).default('done') });

export const NODE_CONFIGS = {
  start: StartConfig,
  call: CallConfig,
  whatsapp: WhatsAppConfig,
  email: EmailConfig,
  payment_link: PaymentLinkConfig,
  sheets: SheetsConfig,
  http: HttpConfig,
  wait: WaitConfig,
  decide: DecideConfig,
  notify: NotifyConfig,
  end: EndConfig,
} as const;

export type NodeType = keyof typeof NODE_CONFIGS;
export const NODE_TYPES = Object.keys(NODE_CONFIGS) as NodeType[];

/** The branch names each step can follow, besides "next" (always allowed). */
export const NODE_BRANCHES: Record<NodeType, string[]> = {
  start: [],
  call: ['answered', 'not_answered'],
  whatsapp: ['failed'],
  email: ['failed'],
  payment_link: ['failed'],
  sheets: ['found', 'not_found', 'failed'],
  http: ['failed'],
  wait: ['done', 'timeout'],
  decide: ['yes', 'no', 'other'], // plus the AI options' names
  notify: [],
  end: [],
};

const RawNode = z.object({
  id,
  type: z.enum(NODE_TYPES as [NodeType, ...NodeType[]]),
  label,
  config: z.unknown().optional(),
  position: z.object({ x: z.number().finite(), y: z.number().finite() }).optional(),
});

const RawEdge = z.object({
  id,
  from: id,
  to: id,
  branch: z.string().trim().max(40).default('next'),
});

export type WfNode<T extends NodeType = NodeType> = {
  id: string;
  type: T;
  label: string;
  config: z.infer<(typeof NODE_CONFIGS)[T]>;
  position?: { x: number; y: number };
};
export type WfEdge = z.infer<typeof RawEdge>;
export type WfGraph = { nodes: WfNode[]; edges: WfEdge[] };

/** Rules the customer sets. Platform hard limits are applied on top (HARD_LIMITS). */
export const Rules = z.object({
  timezone: z.string().trim().max(60).default('Asia/Kolkata'),
  callWindow: z.object({ start: hhmm.default('09:00'), end: hhmm.default('21:00'), days: z.array(z.number().int().min(0).max(6)).min(1).max(7).default([1, 2, 3, 4, 5, 6]) })
    .default({ start: '09:00', end: '21:00', days: [1, 2, 3, 4, 5, 6] }),
  messageWindow: z.object({ start: hhmm.default('08:00'), end: hhmm.default('21:00') }).default({ start: '08:00', end: '21:00' }),
  maxCallsPerPersonPerDay: z.number().int().min(1).max(3).default(2),
  maxActionsPerPersonPerDay: z.number().int().min(1).max(10).default(6),
  stopWords: z.array(z.string().trim().min(2).max(40)).max(20).default(['stop', 'unsubscribe', 'do not call']),
  // Plain-language rules every call and AI decision of this workflow must follow.
  instructions: z.array(z.string().trim().min(3).max(300)).max(20).default([]),
});
export type WfRules = z.infer<typeof Rules>;

export const HARD_LIMITS = {
  maxCallsPerPersonPerDay: 3,
  maxActionsPerPersonPerDay: 10,
  maxStepsPerRun: 200,
  maxRunAgeDays: 90,
  maxParallelBranchesPerRun: 5,
};

export class GraphError extends Error {
  constructor(public readonly issues: string[]) {
    super(issues.join(' '));
  }
}

/** Parses and checks a graph: types, configs, links, one start, every step reachable from it. */
export function parseGraph(input: unknown): WfGraph {
  const raw = z.object({ nodes: z.array(RawNode).max(MAX_NODES), edges: z.array(RawEdge).max(MAX_EDGES) }).safeParse(input);
  if (!raw.success) throw new GraphError(raw.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`));
  const issues: string[] = [];
  const nodes: WfNode[] = [];
  const ids = new Set<string>();
  for (const n of raw.data.nodes) {
    if (ids.has(n.id)) issues.push(`Two steps share the id "${n.id}".`);
    ids.add(n.id);
    const cfg = NODE_CONFIGS[n.type].safeParse(n.config ?? {});
    if (!cfg.success) {
      issues.push(`Step "${n.label}": ${cfg.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'settings'} ${i.message}`).join('; ')}.`);
      continue;
    }
    nodes.push({ id: n.id, type: n.type, label: n.label, config: cfg.data as any, position: n.position });
  }
  const starts = nodes.filter((n) => n.type === 'start');
  if (starts.length !== 1) issues.push('A workflow needs exactly one Start step.');
  const edges: WfEdge[] = [];
  const edgeIds = new Set<string>();
  for (const e of raw.data.edges) {
    if (edgeIds.has(e.id)) { issues.push(`Two links share the id "${e.id}".`); continue; }
    edgeIds.add(e.id);
    const from = nodes.find((n) => n.id === e.from);
    const to = nodes.find((n) => n.id === e.to);
    if (!from || !to) { issues.push(`A link points to a step that does not exist (${e.from} → ${e.to}).`); continue; }
    if (to.type === 'start') { issues.push('Nothing can link back to the Start step.'); continue; }
    if (from.type === 'end') { issues.push(`"${from.label}" ends the workflow and cannot link onward.`); continue; }
    const allowed = new Set(['next', ...NODE_BRANCHES[from.type]]);
    if (from.type === 'decide') for (const o of (from.config as any).options || []) allowed.add(String(o));
    if (!allowed.has(e.branch)) { issues.push(`"${from.label}" has no outcome called "${e.branch}".`); continue; }
    edges.push(e);
  }
  if (!issues.length && starts.length === 1) {
    const seen = new Set<string>([starts[0].id]);
    const queue = [starts[0].id];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const e of edges) if (e.from === cur && !seen.has(e.to)) { seen.add(e.to); queue.push(e.to); }
    }
    const lonely = nodes.filter((n) => !seen.has(n.id)).map((n) => `"${n.label}"`);
    if (lonely.length) issues.push(`These steps cannot be reached from Start: ${lonely.join(', ')}.`);
  }
  if (issues.length) throw new GraphError(issues);
  return { nodes, edges };
}

export function parseRules(input: unknown): WfRules {
  const r = Rules.safeParse(input ?? {});
  if (!r.success) throw new GraphError(r.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`));
  const rules = r.data;
  if (toMinutes(rules.callWindow.start) >= toMinutes(rules.callWindow.end)) throw new GraphError(['Calling hours: the start must be before the end.']);
  if (toMinutes(rules.messageWindow.start) >= toMinutes(rules.messageWindow.end)) throw new GraphError(['Message hours: the start must be before the end.']);
  if (!isValidTimeZone(rules.timezone)) throw new GraphError([`Unknown time zone "${rules.timezone}".`]);
  return rules;
}

export function toMinutes(hm: string): number {
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
}

export function isValidTimeZone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

/** An empty workflow: a Start step only. */
export function emptyGraph(): WfGraph {
  return { nodes: [{ id: 'start', type: 'start', label: 'Start', config: StartConfig.parse({}) as any, position: { x: 0, y: 0 } }], edges: [] };
}
