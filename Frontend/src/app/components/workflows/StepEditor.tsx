import React from 'react';
import { Trash2 } from 'lucide-react';
import type { WorkflowConnection, WorkflowConnectionKind, WorkflowNode } from '../../api';
import { STEP_INFO } from './workflowCatalog';

type Agent = { id: string; name: string };

export const inputCls = 'w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500';
const labelCls = 'block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className={labelCls}>{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] leading-snug text-slate-500 dark:text-slate-400 break-words">{hint}</span>}
    </label>
  );
}

const VARS_HINT = 'Use {{name}}, {{phone}}, {{email}}, any column of your list such as {{amount_due}}, and after a call {{call.summary}} or {{call.result}}.';

function ConnectionSelect({ kind, value, onChange, connections, optional }: { kind: WorkflowConnectionKind; value: string; onChange: (v: string) => void; connections: WorkflowConnection[]; optional?: boolean }) {
  const list = connections.filter((c) => c.kind === kind);
  return (
    <>
      <select className={inputCls} value={value || ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">{optional ? 'No key (public address)' : list.length ? 'Choose…' : 'Add one in the Apps tab first'}</option>
        {list.map((c) => <option key={c.id} value={c.id}>{c.label}{c.status === 'failed' ? ' (test failed)' : ''}</option>)}
      </select>
    </>
  );
}

function linesToList(text: string, max = 20): string[] {
  return text.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, max);
}

/** Settings of the selected step. Every change goes straight into the draft. */
export default function StepEditor({ node, agents, connections, onChange, onDelete }: {
  node: WorkflowNode; agents: Agent[]; connections: WorkflowConnection[];
  onChange: (n: WorkflowNode) => void; onDelete: () => void;
}) {
  const c = node.config || {};
  const set = (patch: Record<string, any>) => onChange({ ...node, config: { ...c, ...patch } });
  const setNested = (key: string, patch: Record<string, any>) => set({ [key]: { ...(c[key] || {}), ...patch } });
  const info = STEP_INFO[node.type];
  const Icon = info.icon;

  return (
    <div data-testid="workflow-step-editor" className="space-y-3 min-w-0">
      <div className="flex items-start gap-2">
        <span className={`shrink-0 rounded-lg p-1.5 ${info.tone}`}><Icon className="w-4 h-4" /></span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-slate-800 dark:text-slate-100">{info.title}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 break-words">{info.help}</p>
        </div>
        {node.type !== 'start' && (
          <button type="button" onClick={onDelete} aria-label="Delete step" className="shrink-0 p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40">
            <Trash2 className="w-4 h-4" />
          </button>
        )}
      </div>

      <Field label="Name of this step">
        <input className={inputCls} value={node.label} maxLength={80} onChange={(e) => onChange({ ...node, label: e.target.value })} />
      </Field>

      {node.type === 'start' && (
        <div className="space-y-3">
          {([
            ['list', 'Contact list', 'You upload people (CSV) in the Activity tab.'],
            ['event', 'Event from your system', 'Your CRM, website or app sends a person to the workflow\'s event address.'],
          ] as const).map(([key, title, hint]) => (
            <label key={key} className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={!!c[key]?.enabled} onChange={(e) => setNested(key, { enabled: e.target.checked })} />
              <span className="min-w-0"><span className="font-semibold text-slate-700 dark:text-slate-200">{title}</span><span className="block text-xs text-slate-500">{hint}</span></span>
            </label>
          ))}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={!!c.incomingCall?.enabled} onChange={(e) => setNested('incomingCall', { enabled: e.target.checked })} />
            <span className="min-w-0"><span className="font-semibold text-slate-700 dark:text-slate-200">Incoming call</span><span className="block text-xs text-slate-500">When someone calls this agent, the workflow continues after the call with what was said.</span></span>
          </label>
          {c.incomingCall?.enabled && (
            <Field label="Agent that answers">
              <select className={inputCls} value={c.incomingCall?.agentId || ''} onChange={(e) => setNested('incomingCall', { agentId: e.target.value || undefined })}>
                <option value="">Choose…</option>
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </Field>
          )}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={!!c.schedule?.enabled} onChange={(e) => setNested('schedule', { enabled: e.target.checked })} />
            <span className="min-w-0"><span className="font-semibold text-slate-700 dark:text-slate-200">Schedule</span><span className="block text-xs text-slate-500">On chosen days, everyone in a Google Sheet (or the rows you filter) is started.</span></span>
          </label>
          {c.schedule?.enabled && (
            <div className="space-y-2 rounded-lg border border-slate-200 dark:border-slate-700 p-2">
              <div className="flex flex-wrap gap-1">
                {DAYS.map((d, i) => {
                  const days: number[] = c.schedule?.days || [];
                  const on = days.includes(i);
                  return <button type="button" key={d} onClick={() => setNested('schedule', { days: on ? days.filter((x) => x !== i) : [...days, i].sort() })} className={`px-2 py-1 rounded-md text-xs font-semibold ${on ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}`}>{d}</button>;
                })}
              </div>
              <Field label="Time"><input type="time" className={inputCls} value={c.schedule?.time || '10:00'} onChange={(e) => setNested('schedule', { time: e.target.value })} /></Field>
              <Field label="Google Sheets connection"><ConnectionSelect kind="google_sheets" value={c.schedule?.connectionId || ''} onChange={(v) => setNested('schedule', { connectionId: v || undefined })} connections={connections} /></Field>
              <Field label="Sheet id" hint="The long id in the sheet's address, between /d/ and /edit."><input className={inputCls} value={c.schedule?.spreadsheetId || ''} onChange={(e) => setNested('schedule', { spreadsheetId: e.target.value.trim() })} /></Field>
              <Field label="Tab name"><input className={inputCls} value={c.schedule?.sheet || ''} onChange={(e) => setNested('schedule', { sheet: e.target.value })} placeholder="Sheet1" /></Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Only rows where column"><input className={inputCls} value={c.schedule?.filterColumn || ''} onChange={(e) => setNested('schedule', { filterColumn: e.target.value })} placeholder="Status" /></Field>
                <Field label="equals"><input className={inputCls} value={c.schedule?.filterValue || ''} onChange={(e) => setNested('schedule', { filterValue: e.target.value })} placeholder="Overdue" /></Field>
              </div>
            </div>
          )}
        </div>
      )}

      {node.type === 'call' && (
        <>
          <Field label="Agent that calls">
            <select className={inputCls} value={c.agentId || ''} onChange={(e) => set({ agentId: e.target.value })}>
              <option value="">{agents.length ? 'Choose…' : 'Create an agent first'}</option>
              {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </Field>
          <Field label="Goal of this call" hint={`The agent keeps its own prompt and voice; this tells it what this call is for. ${VARS_HINT}`}>
            <textarea className={`${inputCls} min-h-[96px]`} maxLength={2000} value={c.goal || ''} onChange={(e) => set({ goal: e.target.value })} placeholder="Remind {{name}} about the site visit on {{visit_date}} and confirm the time." />
          </Field>
          <Field label="Longest call (minutes)">
            <input type="number" min={1} max={30} className={inputCls} value={Math.round((c.maxDurationSec || 600) / 60)} onChange={(e) => set({ maxDurationSec: Math.max(30, Math.min(1800, Number(e.target.value || 10) * 60)) })} />
          </Field>
        </>
      )}

      {node.type === 'whatsapp' && (
        <>
          <Field label="Approved template name" hint="WhatsApp only allows business-started messages from templates Meta approved for your account. The person must have agreed to WhatsApp messages.">
            <input className={inputCls} value={c.templateName || ''} onChange={(e) => set({ templateName: e.target.value.trim() })} placeholder="payment_reminder" />
          </Field>
          <Field label="Language code"><input className={inputCls} value={c.language || 'en'} onChange={(e) => set({ language: e.target.value.trim() })} /></Field>
          <Field label="Template values, one per line ({{1}}, {{2}}, …)" hint={VARS_HINT}>
            <textarea className={`${inputCls} min-h-[80px] font-mono text-xs`} value={(c.variables || []).join('\n')} onChange={(e) => set({ variables: linesToList(e.target.value) })} />
          </Field>
        </>
      )}

      {node.type === 'email' && (
        <>
          <Field label="Send from"><ConnectionSelect kind="email_smtp" value={c.connectionId || ''} onChange={(v) => set({ connectionId: v })} connections={connections} /></Field>
          <Field label="Subject"><input className={inputCls} maxLength={300} value={c.subject || ''} onChange={(e) => set({ subject: e.target.value })} /></Field>
          <Field label="Message" hint={`${VARS_HINT} An unsubscribe link is added at the end.`}>
            <textarea className={`${inputCls} min-h-[140px]`} maxLength={4000} value={c.body || ''} onChange={(e) => set({ body: e.target.value })} />
          </Field>
        </>
      )}

      {node.type === 'payment_link' && (
        <>
          <Field label="Razorpay account"><ConnectionSelect kind="razorpay" value={c.connectionId || ''} onChange={(v) => set({ connectionId: v })} connections={connections} /></Field>
          <Field label="Amount (₹)" hint="Take it from your data, for example {{amount_due}}. Between ₹1 and ₹50 lakh."><input className={inputCls} value={c.amount || ''} onChange={(e) => set({ amount: e.target.value })} /></Field>
          <Field label="What it is for"><input className={inputCls} maxLength={250} value={c.description || ''} onChange={(e) => set({ description: e.target.value })} placeholder="EMI for {{loan_id}}" /></Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Valid for (days)"><input type="number" min={1} max={30} className={inputCls} value={c.expireDays || 7} onChange={(e) => set({ expireDays: Math.max(1, Math.min(30, Number(e.target.value || 7))) })} /></Field>
            <Field label="Your reference"><input className={inputCls} value={c.reference || ''} onChange={(e) => set({ reference: e.target.value })} placeholder="{{loan_id}}" /></Field>
          </div>
          <p className="text-[11px] text-slate-500">Later steps can use {'{{payment_link_url}}'}. A Wait step can wait until it is paid.</p>
        </>
      )}

      {node.type === 'sheets' && (
        <>
          <Field label="Google Sheets connection"><ConnectionSelect kind="google_sheets" value={c.connectionId || ''} onChange={(v) => set({ connectionId: v })} connections={connections} /></Field>
          <Field label="Sheet id" hint="The long id in the sheet's address, between /d/ and /edit. Share the sheet with the service account of the connection."><input className={inputCls} value={c.spreadsheetId || ''} onChange={(e) => set({ spreadsheetId: e.target.value.trim() })} /></Field>
          <Field label="Tab name"><input className={inputCls} value={c.sheet || ''} onChange={(e) => set({ sheet: e.target.value })} /></Field>
          <Field label="Action">
            <select className={inputCls} value={c.action || 'lookup'} onChange={(e) => set({ action: e.target.value })}>
              <option value="lookup">Find a row</option><option value="append">Add a row</option><option value="update">Update a row</option>
            </select>
          </Field>
          {c.action !== 'append' && (
            <div className="grid grid-cols-2 gap-2">
              <Field label="Where column"><input className={inputCls} value={c.matchColumn || ''} onChange={(e) => set({ matchColumn: e.target.value })} /></Field>
              <Field label="equals"><input className={inputCls} value={c.matchValue || ''} onChange={(e) => set({ matchValue: e.target.value })} /></Field>
            </div>
          )}
          {c.action !== 'lookup' && (
            <Field label="Values, one per line: Column = value" hint={VARS_HINT}>
              <textarea className={`${inputCls} min-h-[80px] font-mono text-xs`} value={Object.entries(c.values || {}).map(([k, v]) => `${k} = ${v}`).join('\n')}
                onChange={(e) => set({ values: Object.fromEntries(linesToList(e.target.value, 40).map((l) => { const i = l.indexOf('='); return i > 0 ? [l.slice(0, i).trim(), l.slice(i + 1).trim()] : [l, '']; }).filter(([k]) => k)) })} />
            </Field>
          )}
          {c.action === 'lookup' && <p className="text-[11px] text-slate-500">Later steps can use the row, for example {'{{row.Status}}'}.</p>}
        </>
      )}

      {node.type === 'http' && (
        <>
          <Field label="Key for the app (optional)"><ConnectionSelect kind="http" optional value={c.connectionId || ''} onChange={(v) => set({ connectionId: v || undefined })} connections={connections} /></Field>
          <div className="grid grid-cols-[90px_1fr] gap-2">
            <Field label="Method">
              <select className={inputCls} value={c.method || 'POST'} onChange={(e) => set({ method: e.target.value })}>
                {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => <option key={m}>{m}</option>)}
              </select>
            </Field>
            <Field label="Address (https)"><input className={inputCls} value={c.url || ''} onChange={(e) => set({ url: e.target.value.trim() })} /></Field>
          </div>
          <Field label="Body (JSON)" hint={VARS_HINT}><textarea className={`${inputCls} min-h-[90px] font-mono text-xs`} value={c.body || ''} onChange={(e) => set({ body: e.target.value })} /></Field>
          <Field label="Save the answer as" hint="Later steps can use {{response.field}}."><input className={inputCls} value={c.saveAs || 'response'} onChange={(e) => set({ saveAs: e.target.value.replace(/[^A-Za-z0-9_]/g, '') })} /></Field>
        </>
      )}

      {node.type === 'wait' && (
        <>
          <Field label="Wait">
            <select className={inputCls} value={c.mode === 'until' ? (c.event || 'payment_paid') : 'duration'} onChange={(e) => set(e.target.value === 'duration' ? { mode: 'duration' } : { mode: 'until', event: e.target.value })}>
              <option value="duration">A set time</option>
              <option value="payment_paid">Until the payment link is paid</option>
              <option value="whatsapp_reply">Until the person replies on WhatsApp</option>
            </select>
          </Field>
          <DurationInput label={c.mode === 'until' ? 'Give up after' : 'How long'} minutes={c.mode === 'until' ? (c.timeoutMinutes || 4320) : (c.minutes || 1440)} onChange={(m) => set(c.mode === 'until' ? { timeoutMinutes: Math.max(5, m) } : { minutes: Math.max(1, m) })} />
        </>
      )}

      {node.type === 'decide' && (
        <>
          <Field label="Decide by">
            <select className={inputCls} value={c.mode || 'rule'} onChange={(e) => set({ mode: e.target.value })}>
              <option value="rule">A rule</option><option value="ai">AI reads what happened</option>
            </select>
          </Field>
          {c.mode === 'ai' ? (
            <>
              <Field label="Question" hint="Answered from the call summary and the person's data."><textarea className={`${inputCls} min-h-[70px]`} value={c.question || ''} onChange={(e) => set({ question: e.target.value })} placeholder="Did the person agree to a site visit?" /></Field>
              <Field label="Answers, comma separated (up to 8)" hint="Each answer gets its own connection point; anything else goes to “Anything else”.">
                <input className={inputCls} value={(c.options || []).join(', ')} onChange={(e) => set({ options: e.target.value.split(',').map((s) => s.trim().toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '')).filter(Boolean).slice(0, 8) })} placeholder="interested, not_interested, call_later" />
              </Field>
            </>
          ) : (
            <>
              <Field label="Check" hint="For example call.answered, call.result, amount_due, row.Status."><input className={inputCls} value={c.variable || ''} onChange={(e) => set({ variable: e.target.value.trim() })} /></Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Is">
                  <select className={inputCls} value={c.op || 'eq'} onChange={(e) => set({ op: e.target.value })}>
                    <option value="eq">equal to</option><option value="neq">not equal to</option><option value="contains">contains</option>
                    <option value="gt">more than</option><option value="lt">less than</option><option value="empty">empty</option><option value="not_empty">not empty</option>
                  </select>
                </Field>
                {!['empty', 'not_empty'].includes(c.op) && <Field label="Value"><input className={inputCls} value={c.value || ''} onChange={(e) => set({ value: e.target.value })} /></Field>}
              </div>
            </>
          )}
        </>
      )}

      {node.type === 'notify' && (
        <Field label="Message to your team" hint={VARS_HINT}><textarea className={`${inputCls} min-h-[80px]`} maxLength={1000} value={c.message || ''} onChange={(e) => set({ message: e.target.value })} /></Field>
      )}

      {node.type === 'end' && (
        <Field label="Outcome" hint="Shown in the activity log, for example paid, booked, not_interested."><input className={inputCls} maxLength={80} value={c.outcome || ''} onChange={(e) => set({ outcome: e.target.value })} /></Field>
      )}
    </div>
  );
}

function DurationInput({ label, minutes, onChange }: { label: string; minutes: number; onChange: (m: number) => void }) {
  const unit = minutes % 1440 === 0 ? 1440 : minutes % 60 === 0 ? 60 : 1;
  return (
    <Field label={label}>
      <div className="grid grid-cols-[1fr_110px] gap-2">
        <input type="number" min={1} className={inputCls} value={minutes / unit} onChange={(e) => onChange(Math.round(Math.max(1, Number(e.target.value || 1)) * unit))} />
        <select className={inputCls} value={unit} onChange={(e) => onChange(Math.max(1, Math.round((minutes / unit) * Number(e.target.value))))}>
          <option value={1}>minutes</option><option value={60}>hours</option><option value={1440}>days</option>
        </select>
      </div>
    </Field>
  );
}
