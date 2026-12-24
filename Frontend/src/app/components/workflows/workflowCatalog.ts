import type { LucideIcon } from 'lucide-react';
import { Bell, Clock, Flag, GitBranch, Globe, IndianRupee, Mail, MessageCircle, Phone, Play, FileSpreadsheet } from 'lucide-react';
import type { WorkflowEdge, WorkflowGraph, WorkflowNode, WorkflowRules, WorkflowStepType } from '../../api';

/** What each step does, in the words shown to the business. */
export const STEP_INFO: Record<WorkflowStepType, { title: string; help: string; icon: LucideIcon; tone: string }> = {
  start: { title: 'Start', help: 'What begins a person\'s run: your list, an event from your system, a schedule or an incoming call.', icon: Play, tone: 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' },
  call: { title: 'Call', help: 'One of your voice agents calls the person with a goal for this call.', icon: Phone, tone: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300' },
  whatsapp: { title: 'WhatsApp', help: 'Sends one of your approved WhatsApp templates. Photos, videos and locations go in as links.', icon: MessageCircle, tone: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300' },
  email: { title: 'Email', help: 'Sends an email from your own mail account, with an unsubscribe link.', icon: Mail, tone: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300' },
  payment_link: { title: 'Payment link', help: 'Creates a payment link for this person in your own Razorpay account.', icon: IndianRupee, tone: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300' },
  sheets: { title: 'Google Sheet', help: 'Finds, adds or updates a row in your Google Sheet.', icon: FileSpreadsheet, tone: 'bg-lime-100 text-lime-700 dark:bg-lime-950 dark:text-lime-300' },
  http: { title: 'Any app', help: 'Sends a request to any app or system with its address and key.', icon: Globe, tone: 'bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-950 dark:text-fuchsia-300' },
  wait: { title: 'Wait', help: 'Waits a set time, or until the person pays or replies.', icon: Clock, tone: 'bg-orange-100 text-orange-700 dark:bg-orange-950 dark:text-orange-300' },
  decide: { title: 'Decide', help: 'Chooses the next step by a rule or by what happened on the call.', icon: GitBranch, tone: 'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300' },
  notify: { title: 'Tell my team', help: 'Shows a notification to your team in the dashboard.', icon: Bell, tone: 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300' },
  end: { title: 'End', help: 'Finishes the person\'s run with an outcome.', icon: Flag, tone: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-200' },
};

export const ADDABLE_STEPS: WorkflowStepType[] = ['call', 'whatsapp', 'email', 'payment_link', 'sheets', 'http', 'wait', 'decide', 'notify', 'end'];

const BRANCH_NAMES: Record<string, string> = {
  next: 'Then', answered: 'Answered', not_answered: 'Not answered', failed: 'If it fails', found: 'Found', not_found: 'Not found',
  done: 'Done', timeout: 'Timed out', yes: 'Yes', no: 'No', other: 'Anything else',
};
export function branchLabel(node: WorkflowNode | undefined, branch: string): string {
  if (node?.type === 'wait' && branch === 'done') return node.config?.mode === 'until' ? (node.config?.event === 'whatsapp_reply' ? 'Replied' : 'Paid') : 'After the wait';
  return BRANCH_NAMES[branch] || branch.replace(/_/g, ' ');
}

/** The ways a step can continue (one connection point each). */
export function stepBranches(node: WorkflowNode): string[] {
  const c = node.config || {};
  switch (node.type) {
    case 'end': return [];
    case 'call': return ['answered', 'not_answered'];
    case 'whatsapp': case 'email': case 'payment_link': case 'http': return ['next', 'failed'];
    case 'sheets': return c.action === 'lookup' || !c.action ? ['found', 'not_found', 'failed'] : ['next', 'failed'];
    case 'wait': return c.mode === 'until' ? ['done', 'timeout'] : ['done'];
    case 'decide': {
      if (c.mode !== 'ai') return ['yes', 'no'];
      const options: string[] = Array.isArray(c.options) && c.options.length ? c.options : ['yes', 'no'];
      return [...options, 'other'];
    }
    default: return ['next'];
  }
}

export function defaultConfig(type: WorkflowStepType): Record<string, any> {
  switch (type) {
    case 'start': return { list: { enabled: true }, event: { enabled: false }, incomingCall: { enabled: false }, schedule: { enabled: false, days: [1, 2, 3, 4, 5], time: '10:00' } };
    case 'call': return { agentId: '', goal: '', maxDurationSec: 600 };
    case 'whatsapp': return { templateName: '', language: 'en', variables: ['{{name}}'] };
    case 'email': return { connectionId: '', subject: '', body: 'Hello {{name}},\n\n' };
    case 'payment_link': return { connectionId: '', amount: '{{amount_due}}', description: '', expireDays: 7, reference: '' };
    case 'sheets': return { connectionId: '', spreadsheetId: '', sheet: 'Sheet1', action: 'lookup', matchColumn: 'Phone', matchValue: '{{phone}}', values: {} };
    case 'http': return { method: 'POST', url: 'https://', body: '{"name": "{{name}}", "phone": "{{phone}}"}', saveAs: 'response' };
    case 'wait': return { mode: 'duration', minutes: 1440, timeoutMinutes: 4320 };
    case 'decide': return { mode: 'rule', variable: 'call.answered', op: 'eq', value: 'true', question: '', options: [] };
    case 'notify': return { message: '{{name}} ({{phone}}): ' };
    case 'end': return { outcome: 'done' };
  }
}

export function defaultRules(): WorkflowRules {
  return {
    timezone: 'Asia/Kolkata', callWindow: { start: '09:00', end: '21:00', days: [1, 2, 3, 4, 5, 6] }, messageWindow: { start: '08:00', end: '21:00' },
    maxCallsPerPersonPerDay: 2, maxActionsPerPersonPerDay: 6, stopWords: ['stop', 'unsubscribe', 'do not call'], instructions: [],
  };
}

export function emptyGraph(): WorkflowGraph {
  return { nodes: [{ id: 'start', type: 'start', label: 'Start', config: defaultConfig('start'), position: { x: 0, y: 0 } }], edges: [] };
}

export const newStepId = (type: string) => `${type}_${Math.random().toString(36).slice(2, 7)}`;
export const edgeId = (e: Pick<WorkflowEdge, 'from' | 'to' | 'branch'>) => `e_${e.from}_${e.to}_${e.branch}`.slice(0, 64);

/**
 * Checks the browser can do before saving (the server repeats all of them): steps without the
 * setting they need, and steps that nothing leads to.
 */
export function localIssues(graph: WorkflowGraph): Array<{ nodeId?: string; text: string }> {
  const out: Array<{ nodeId?: string; text: string }> = [];
  const need = (n: WorkflowNode, ok: unknown, what: string) => { if (!ok) out.push({ nodeId: n.id, text: `"${n.label}": ${what}.` }); };
  for (const n of graph.nodes) {
    const c = n.config || {};
    if (n.type === 'call') { need(n, c.agentId, 'choose the agent that calls'); }
    if (n.type === 'whatsapp') need(n, String(c.templateName || '').trim(), 'enter the WhatsApp template name');
    if (n.type === 'email') { need(n, c.connectionId, 'choose the email account'); need(n, String(c.subject || '').trim(), 'add a subject'); }
    if (n.type === 'payment_link') { need(n, c.connectionId, 'choose the Razorpay account'); need(n, String(c.description || '').trim(), 'add what the payment is for'); }
    if (n.type === 'sheets') { need(n, c.connectionId, 'choose the Google Sheets connection'); need(n, String(c.spreadsheetId || '').length >= 10, 'paste the sheet id'); }
    if (n.type === 'http') need(n, /^https:\/\/.+/.test(String(c.url || '')), 'enter an https:// address');
    if (n.type === 'notify') need(n, String(c.message || '').trim(), 'write the message');
    if (n.type === 'decide' && c.mode === 'ai') need(n, String(c.question || '').trim(), 'write the question');
    if (n.type === 'decide' && c.mode !== 'ai') need(n, String(c.variable || '').trim(), 'choose what to check');
    if (n.type === 'start' && c.incomingCall?.enabled) need(n, c.incomingCall?.agentId, 'choose the agent that answers incoming calls');
    if (n.type !== 'start' && !graph.edges.some((e) => e.to === n.id)) out.push({ nodeId: n.id, text: `"${n.label}": nothing leads to this step yet.` });
  }
  if (graph.nodes.length < 2) out.push({ text: 'Add at least one step after Start.' });
  return out;
}

/** Simple CSV reader (quoted fields, commas inside quotes, CRLF). */
export function parseCsv(text: string, maxRows = 2000): { headers: string[]; rows: string[][] } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
      if (rows.length > maxRows + 1) break;
    } else field += ch;
  }
  if (field || row.length) { row.push(field); if (row.some((x) => x.trim())) rows.push(row); }
  const headers = (rows.shift() || []).map((h) => h.replace(/^\uFEFF/, '').trim());
  return { headers, rows };
}
