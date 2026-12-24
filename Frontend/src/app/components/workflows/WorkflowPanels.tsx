import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Copy, KeyRound, Plus, RefreshCw, Square, Trash2, Upload, XCircle } from 'lucide-react';
import {
  addWorkflowOptOut, deleteWorkflowConnection, importWorkflowList, listWorkflowEvents, listWorkflowRuns, rotateWorkflowHookToken,
  saveWorkflowConnection, startWorkflowTestRun, stopWorkflowRun, testWorkflowConnection, workflowHookUrl,
  type WorkflowConnection, type WorkflowConnectionKind, type WorkflowEvent, type WorkflowImportRow, type WorkflowRules, type WorkflowRun, type WorkflowView,
} from '../../api';
import { confirmDialog, showErrorDialog } from '../../lib/systemDialog';
import { Field, inputCls } from './StepEditor';
import { parseCsv } from './workflowCatalog';

const btn = 'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors disabled:opacity-50';
export const primaryBtn = `${btn} bg-indigo-600 text-white hover:bg-indigo-700`;
export const secondaryBtn = `${btn} border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800`;
const card = 'rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 min-w-0';

const KIND_INFO: Record<WorkflowConnectionKind, { title: string; secretLabel: string; secretHint: string }> = {
  email_smtp: { title: 'Email (your mail account)', secretLabel: 'Password', secretHint: 'For Gmail or Outlook, create an app password in your account security settings.' },
  razorpay: { title: 'Razorpay (payment links)', secretLabel: 'Key secret', secretHint: 'Razorpay Dashboard → Account & Settings → API Keys. Use test keys while testing.' },
  google_sheets: { title: 'Google Sheets', secretLabel: 'Service-account key file (JSON)', secretHint: 'Google Cloud → IAM → Service accounts → Keys → Add key (JSON). Paste the whole file, then share your sheet with the account\'s email.' },
  http: { title: 'Any app (API key)', secretLabel: 'API key or token', secretHint: 'Sent in the header you choose on every request to this app.' },
};

// ─── Apps ────────────────────────────────────────────────────────────────────

export function AppsPanel({ connections, onChanged }: { connections: WorkflowConnection[]; onChanged: () => void }) {
  const [kind, setKind] = useState<WorkflowConnectionKind>('email_smtp');
  const [label, setLabel] = useState('');
  const [config, setConfig] = useState<Record<string, string>>({});
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(connections.length === 0);

  const save = async () => {
    setBusy('save');
    try {
      const cfg: Record<string, unknown> = { ...config };
      if (kind === 'email_smtp') cfg.port = Number(config.port || 587);
      const saved = await saveWorkflowConnection({ kind, label: label.trim(), config: cfg, secret });
      setLabel(''); setConfig({}); setSecret(''); setOpen(false);
      onChanged();
      await testWorkflowConnection(saved.id).catch(() => null);
      onChanged();
    } catch (err) { void showErrorDialog(err); } finally { setBusy(null); }
  };
  const test = async (id: string) => {
    setBusy(id);
    try { await testWorkflowConnection(id); onChanged(); } catch (err) { void showErrorDialog(err); } finally { setBusy(null); }
  };
  const remove = async (id: string) => {
    if (!(await confirmDialog({ title: 'Remove this connection?', message: 'Steps that use it stop working until you choose another connection.', confirmLabel: 'Remove', danger: true }))) return;
    setBusy(id);
    try { await deleteWorkflowConnection(id); onChanged(); } catch (err) { void showErrorDialog(err); } finally { setBusy(null); }
  };
  const cfg = (k: string, placeholder = '', type = 'text') => (
    <input type={type} className={inputCls} value={config[k] || ''} placeholder={placeholder} onChange={(e) => setConfig({ ...config, [k]: e.target.value })} />
  );

  return (
    <div className="space-y-4" data-testid="workflow-apps">
      <p className="text-sm text-slate-600 dark:text-slate-300">Connect your own accounts. Keys are stored encrypted, are never shown again, and are used only by your workflow.</p>
      <div className="grid gap-3 md:grid-cols-2">
        {connections.map((c) => (
          <div key={c.id} className={card}>
            <div className="flex items-start gap-2">
              {c.status === 'ok' ? <CheckCircle2 className="w-4 h-4 mt-0.5 text-emerald-600 shrink-0" /> : c.status === 'failed' ? <XCircle className="w-4 h-4 mt-0.5 text-red-600 shrink-0" /> : <KeyRound className="w-4 h-4 mt-0.5 text-slate-400 shrink-0" />}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-slate-800 dark:text-slate-100 break-words">{c.label}</p>
                <p className="text-xs text-slate-500 break-words">{KIND_INFO[c.kind]?.title} · {c.kind === 'google_sheets' ? String(c.config.clientEmail || '') : c.kind === 'email_smtp' ? String(c.config.fromEmail || '') : `key …${c.secretLast4}`}</p>
                {c.status === 'failed' && c.lastError && <p className="mt-1 text-xs text-red-600 break-words">{c.lastError}</p>}
                {c.status === 'untested' && <p className="mt-1 text-xs text-amber-600">Not tested yet.</p>}
              </div>
            </div>
            <div className="mt-3 flex gap-2">
              <button type="button" className={secondaryBtn} disabled={busy === c.id} onClick={() => test(c.id)}>Test</button>
              <button type="button" className={secondaryBtn} disabled={busy === c.id} onClick={() => remove(c.id)}><Trash2 className="w-3.5 h-3.5" />Remove</button>
            </div>
          </div>
        ))}
      </div>

      {!open ? (
        <button type="button" className={secondaryBtn} onClick={() => setOpen(true)}><Plus className="w-3.5 h-3.5" />Connect an app</button>
      ) : (
        <div className={`${card} space-y-3`}>
          <p className="text-sm font-bold text-slate-800 dark:text-slate-100">Connect an app</p>
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="App">
              <select className={inputCls} value={kind} onChange={(e) => { setKind(e.target.value as WorkflowConnectionKind); setConfig({}); }}>
                {(Object.keys(KIND_INFO) as WorkflowConnectionKind[]).map((k) => <option key={k} value={k}>{KIND_INFO[k].title}</option>)}
              </select>
            </Field>
            <Field label="Name"><input className={inputCls} value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} placeholder="Collections mailbox" /></Field>
            {kind === 'email_smtp' && (<>
              <Field label="Mail server (SMTP host)">{cfg('host', 'smtp.gmail.com')}</Field>
              <Field label="Port" hint="587 (most), 465 (SSL), 2525 or 25.">{cfg('port', '587')}</Field>
              <Field label="Username">{cfg('username', 'you@yourcompany.com')}</Field>
              <Field label="Send as (email)">{cfg('fromEmail', 'you@yourcompany.com', 'email')}</Field>
              <Field label="Sender name (optional)">{cfg('fromName', 'Your company')}</Field>
            </>)}
            {kind === 'razorpay' && <Field label="Key id">{cfg('keyId', 'rzp_test_…')}</Field>}
            {kind === 'http' && (<>
              <Field label="App address (optional)" hint="Used by Test. Private and local addresses are refused.">{cfg('baseUrl', 'https://api.yourapp.com/health')}</Field>
              <Field label="Header name">{cfg('headerName', 'Authorization')}</Field>
              <Field label="Before the key">{cfg('headerPrefix', 'Bearer ')}</Field>
            </>)}
          </div>
          <Field label={KIND_INFO[kind].secretLabel} hint={KIND_INFO[kind].secretHint}>
            {kind === 'google_sheets'
              ? <textarea className={`${inputCls} min-h-[100px] font-mono text-xs`} value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" spellCheck={false} />
              : <input type="password" className={inputCls} value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" />}
          </Field>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primaryBtn} disabled={busy === 'save' || !label.trim() || !secret} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save and test'}</button>
            {connections.length > 0 && <button type="button" className={secondaryBtn} onClick={() => setOpen(false)}>Cancel</button>}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Rules ───────────────────────────────────────────────────────────────────

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function RulesPanel({ rules, onChange }: { rules: WorkflowRules; onChange: (r: WorkflowRules) => void }) {
  const [newRule, setNewRule] = useState('');
  return (
    <div className="space-y-4 max-w-3xl" data-testid="workflow-rules">
      <p className="text-sm text-slate-600 dark:text-slate-300">The workflow works by itself inside these rules. Platform limits always apply on top: at most 3 calls and 10 messages per person per day, and opt-outs always win.</p>
      <div className={`${card} space-y-3`}>
        <p className="text-sm font-bold text-slate-800 dark:text-slate-100">When people may be contacted</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Calls from"><input type="time" className={inputCls} value={rules.callWindow.start} onChange={(e) => onChange({ ...rules, callWindow: { ...rules.callWindow, start: e.target.value } })} /></Field>
          <Field label="Calls until"><input type="time" className={inputCls} value={rules.callWindow.end} onChange={(e) => onChange({ ...rules, callWindow: { ...rules.callWindow, end: e.target.value } })} /></Field>
        </div>
        <div className="flex flex-wrap gap-1">
          {DAYS.map((d, i) => {
            const on = rules.callWindow.days.includes(i);
            return <button type="button" key={d} onClick={() => onChange({ ...rules, callWindow: { ...rules.callWindow, days: on ? rules.callWindow.days.filter((x) => x !== i) : [...rules.callWindow.days, i].sort() } })} className={`px-2.5 py-1 rounded-md text-xs font-semibold ${on ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}`}>{d}</button>;
          })}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Messages from"><input type="time" className={inputCls} value={rules.messageWindow.start} onChange={(e) => onChange({ ...rules, messageWindow: { ...rules.messageWindow, start: e.target.value } })} /></Field>
          <Field label="Messages until"><input type="time" className={inputCls} value={rules.messageWindow.end} onChange={(e) => onChange({ ...rules, messageWindow: { ...rules.messageWindow, end: e.target.value } })} /></Field>
        </div>
        <Field label="Time zone" hint="Hours are in this time zone (India: Asia/Kolkata).">
          <input className={inputCls} value={rules.timezone} onChange={(e) => onChange({ ...rules, timezone: e.target.value.trim() })} />
        </Field>
        <p className="text-[11px] text-slate-500">Telemarketing in India: 09:00 to 21:00. Loan recovery calls: 08:00 to 19:00 (RBI).</p>
      </div>
      <div className={`${card} grid gap-3 sm:grid-cols-2`}>
        <Field label="Calls per person per day (1–3)"><input type="number" min={1} max={3} className={inputCls} value={rules.maxCallsPerPersonPerDay} onChange={(e) => onChange({ ...rules, maxCallsPerPersonPerDay: Math.max(1, Math.min(3, Number(e.target.value || 1))) })} /></Field>
        <Field label="Calls and messages per person per day (1–10)"><input type="number" min={1} max={10} className={inputCls} value={rules.maxActionsPerPersonPerDay} onChange={(e) => onChange({ ...rules, maxActionsPerPersonPerDay: Math.max(1, Math.min(10, Number(e.target.value || 1))) })} /></Field>
        <Field label="Stop words (comma separated)" hint="A WhatsApp reply with one of these ends the person's run.">
          <input className={inputCls} value={rules.stopWords.join(', ')} onChange={(e) => onChange({ ...rules, stopWords: e.target.value.split(',').map((s) => s.trim()).filter((s) => s.length >= 2).slice(0, 20) })} />
        </Field>
      </div>
      <div className={`${card} space-y-3`}>
        <p className="text-sm font-bold text-slate-800 dark:text-slate-100">Rules the agent must follow</p>
        <p className="text-xs text-slate-500">Given to every call and every AI decision of this workflow, for example “Never offer a discount above 5%”.</p>
        <ul className="space-y-2">
          {rules.instructions.map((r, i) => (
            <li key={i} className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
              <span className="min-w-0 flex-1 break-words">{r}</span>
              <button type="button" aria-label="Remove rule" className="p-1 text-slate-400 hover:text-red-600" onClick={() => onChange({ ...rules, instructions: rules.instructions.filter((_, j) => j !== i) })}><Trash2 className="w-3.5 h-3.5" /></button>
            </li>
          ))}
        </ul>
        <div className="flex gap-2">
          <input className={inputCls} value={newRule} maxLength={300} onChange={(e) => setNewRule(e.target.value)} placeholder="Add a rule" onKeyDown={(e) => { if (e.key === 'Enter' && newRule.trim().length >= 3) { onChange({ ...rules, instructions: [...rules.instructions, newRule.trim()].slice(0, 20) }); setNewRule(''); } }} />
          <button type="button" className={secondaryBtn} disabled={newRule.trim().length < 3 || rules.instructions.length >= 20} onClick={() => { onChange({ ...rules, instructions: [...rules.instructions, newRule.trim()] }); setNewRule(''); }}>Add</button>
        </div>
      </div>
    </div>
  );
}

// ─── Activity ────────────────────────────────────────────────────────────────

const STATUS_TONE: Record<string, string> = {
  pending: 'bg-slate-100 text-slate-600', waiting: 'bg-amber-50 text-amber-700', running: 'bg-indigo-50 text-indigo-700',
  done: 'bg-emerald-50 text-emerald-700', stopped: 'bg-slate-100 text-slate-500', failed: 'bg-red-50 text-red-600',
};
const fmt = (d: string | null) => (d ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

function toRows(text: string): { rows: WorkflowImportRow[]; error: string | null } {
  const { headers, rows } = parseCsv(text, 2000);
  if (!headers.length) return { rows: [], error: 'The file is empty.' };
  const lower = headers.map((h) => h.toLowerCase());
  const find = (...names: string[]) => lower.findIndex((h) => names.includes(h));
  const iPhone = find('phone', 'mobile', 'phone number', 'number', 'contact');
  const iEmail = find('email', 'email address', 'e-mail');
  const iName = find('name', 'full name', 'customer name');
  const iRef = find('reference', 'id', 'ref');
  if (iPhone < 0 && iEmail < 0) return { rows: [], error: 'Add a column named phone or email.' };
  if (rows.length > 2000) return { rows: [], error: 'Up to 2,000 people per upload.' };
  return {
    error: null,
    rows: rows.map((r) => {
      const vars: Record<string, string> = {};
      headers.forEach((h, i) => { if (![iPhone, iEmail, iName, iRef].includes(i) && h) vars[h.replace(/[^A-Za-z0-9_]/g, '_')] = String(r[i] ?? '').trim(); });
      return { phone: iPhone >= 0 ? r[iPhone]?.trim() : undefined, email: iEmail >= 0 ? r[iEmail]?.trim() : undefined, name: iName >= 0 ? r[iName]?.trim() : undefined, reference: iRef >= 0 ? r[iRef]?.trim() : undefined, vars };
    }),
  };
}

export function ActivityPanel({ workflow, nodeLabel, onChanged }: { workflow: WorkflowView; nodeLabel: (id: string | null) => string; onChanged: () => void }) {
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [events, setEvents] = useState<WorkflowEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [upload, setUpload] = useState<{ rows: WorkflowImportRow[]; file: string } | null>(null);
  const [optIn, setOptIn] = useState(false);
  const [optInSource, setOptInSource] = useState('');
  const [result, setResult] = useState<string | null>(null);
  const [testPerson, setTestPerson] = useState({ phone: '', email: '', name: '' });
  const [testOptIn, setTestOptIn] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [optOut, setOptOut] = useState({ channel: 'all' as 'call' | 'email' | 'whatsapp' | 'all', address: '' });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [r, e] = await Promise.all([listWorkflowRuns(), listWorkflowEvents()]);
      setRuns(r); setEvents(e);
    } catch (err) { void showErrorDialog(err); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const onFile = async (f: File | undefined) => {
    setResult(null);
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) { setResult('The file is larger than 2 MB.'); return; }
    const { rows, error } = toRows(await f.text());
    if (error) { setResult(error); setUpload(null); return; }
    setUpload({ rows, file: f.name });
  };
  const startUpload = async () => {
    if (!upload) return;
    setBusy('upload');
    try {
      const r = await importWorkflowList({ rows: upload.rows, whatsappOptIn: optIn, optInSource: optIn ? optInSource.trim() : undefined });
      setResult(`${r.started} started${r.skippedCount ? `, ${r.skippedCount} skipped (${r.skipped.slice(0, 3).map((s) => `row ${s.row}: ${s.reason}`).join('; ')}${r.skippedCount > 3 ? '; …' : ''})` : ''}.`);
      setUpload(null);
      await load(); onChanged();
    } catch (err) { void showErrorDialog(err); } finally { setBusy(null); }
  };
  const runTest = async () => {
    setBusy('test');
    try {
      await startWorkflowTestRun({
        phone: testPerson.phone || undefined, email: testPerson.email || undefined, name: testPerson.name || undefined,
        ...(testOptIn && testPerson.phone ? { whatsappOptIn: true, optInSource: 'Account user testing the workflow on their own number' } : {}),
      });
      setResult('Test started. It follows your rules and hours; watch the log below.');
      await load();
    } catch (err) { void showErrorDialog(err); } finally { setBusy(null); }
  };
  const stop = async (id: string) => {
    setBusy(id);
    try { await stopWorkflowRun(id); await load(); onChanged(); } catch (err) { void showErrorDialog(err); } finally { setBusy(null); }
  };
  const newToken = async () => {
    if (workflow.hookTokenLast4 && !(await confirmDialog({ title: 'Make a new secret?', message: 'The old secret stops working at once. Update your systems with the new one.', confirmLabel: 'Make new secret', danger: true }))) return;
    setBusy('token');
    try { setToken((await rotateWorkflowHookToken()).token); onChanged(); } catch (err) { void showErrorDialog(err); } finally { setBusy(null); }
  };
  const saveOptOut = async () => {
    setBusy('optout');
    try { await addWorkflowOptOut(optOut.channel, optOut.address.trim()); setOptOut({ ...optOut, address: '' }); setResult('Opt-out saved. The workflow will not contact that address on that channel.'); } catch (err) { void showErrorDialog(err); } finally { setBusy(null); }
  };

  const start = workflow.graph.nodes.find((n) => n.type === 'start')?.config || {};
  return (
    <div className="space-y-4" data-testid="workflow-activity">
      <div className="grid gap-4 lg:grid-cols-2">
        <div className={`${card} space-y-3`}>
          <p className="text-sm font-bold text-slate-800 dark:text-slate-100">Add people (CSV)</p>
          <p className="text-xs text-slate-500">Columns: phone and/or email, name, and anything your steps use (for example amount_due, loan_id, property_name). Up to 2,000 rows.</p>
          {!start.list?.enabled && <p className="text-xs text-amber-600">Turn on “Contact list” in the Start step to use uploads.</p>}
          <label className={`${secondaryBtn} cursor-pointer w-fit`}>
            <Upload className="w-3.5 h-3.5" />Choose file
            <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          {upload && <p className="text-xs text-slate-600 dark:text-slate-300 break-words">{upload.file}: {upload.rows.length} people</p>}
          <label className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300">
            <input type="checkbox" className="mt-0.5" checked={optIn} onChange={(e) => setOptIn(e.target.checked)} />
            <span>These people agreed to receive WhatsApp messages from us.</span>
          </label>
          {optIn && <Field label="Where they agreed" hint="Kept as proof, for example “Website enquiry form with WhatsApp consent box”."><input className={inputCls} value={optInSource} maxLength={300} onChange={(e) => setOptInSource(e.target.value)} /></Field>}
          <button type="button" className={primaryBtn} disabled={!upload || busy === 'upload' || workflow.status !== 'active' || (optIn && !optInSource.trim())} onClick={startUpload}>{busy === 'upload' ? 'Starting…' : 'Start these people'}</button>
          {workflow.status !== 'active' && <p className="text-xs text-slate-500">Switch the workflow on to start uploads.</p>}
        </div>

        <div className={`${card} space-y-3`}>
          <p className="text-sm font-bold text-slate-800 dark:text-slate-100">Test with your own number</p>
          <p className="text-xs text-slate-500">Runs the saved workflow once for you, even while it is off. Calls use your minutes.</p>
          <div className="grid gap-2 sm:grid-cols-3">
            <input className={inputCls} placeholder="Phone" value={testPerson.phone} onChange={(e) => setTestPerson({ ...testPerson, phone: e.target.value })} />
            <input className={inputCls} placeholder="Email" value={testPerson.email} onChange={(e) => setTestPerson({ ...testPerson, email: e.target.value })} />
            <input className={inputCls} placeholder="Name" value={testPerson.name} onChange={(e) => setTestPerson({ ...testPerson, name: e.target.value })} />
          </div>
          <label className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300">
            <input type="checkbox" className="mt-0.5" checked={testOptIn} onChange={(e) => setTestOptIn(e.target.checked)} />
            <span>This is my own number and I agree to receive this workflow's WhatsApp messages on it.</span>
          </label>
          <button type="button" className={secondaryBtn} disabled={busy === 'test' || !workflow.id || (!testPerson.phone && !testPerson.email)} onClick={runTest}>{busy === 'test' ? 'Starting…' : 'Start test'}</button>
        </div>

        <div className={`${card} space-y-3`}>
          <p className="text-sm font-bold text-slate-800 dark:text-slate-100">Event address (your CRM, website or app)</p>
          <p className="text-xs text-slate-500 break-words">POST JSON {'{ "phone": "...", "name": "...", "vars": { ... }, "dedupeKey": "order-123" }'} with the header Authorization: Bearer &lt;secret&gt;. Turn on “Event” in the Start step.</p>
          <div className="flex items-center gap-2 min-w-0">
            <code className="min-w-0 flex-1 truncate rounded-md bg-slate-100 dark:bg-slate-800 px-2 py-1.5 text-xs">{workflowHookUrl()}</code>
            <button type="button" aria-label="Copy address" className={secondaryBtn} onClick={() => navigator.clipboard?.writeText(workflowHookUrl())}><Copy className="w-3.5 h-3.5" /></button>
          </div>
          {token ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-2">
              <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">Copy this secret now. It is not shown again.</p>
              <code data-testid="workflow-hook-token" className="block break-all text-xs mt-1">{token}</code>
            </div>
          ) : (
            <p className="text-xs text-slate-500">{workflow.hookTokenLast4 ? `Secret ends in …${workflow.hookTokenLast4}.` : 'No secret yet.'}</p>
          )}
          <button type="button" className={secondaryBtn} disabled={busy === 'token' || !workflow.id} onClick={newToken}><KeyRound className="w-3.5 h-3.5" />{workflow.hookTokenLast4 ? 'New secret' : 'Create secret'}</button>
        </div>

        <div className={`${card} space-y-3`}>
          <p className="text-sm font-bold text-slate-800 dark:text-slate-100">Do not contact</p>
          <p className="text-xs text-slate-500">People who ask to stop. Email unsubscribes and WhatsApp opt-outs are added by themselves.</p>
          <div className="grid gap-2 sm:grid-cols-[130px_1fr]">
            <select className={inputCls} value={optOut.channel} onChange={(e) => setOptOut({ ...optOut, channel: e.target.value as any })}>
              <option value="all">Everything</option><option value="call">Calls</option><option value="whatsapp">WhatsApp</option><option value="email">Email</option>
            </select>
            <input className={inputCls} placeholder="Phone or email" value={optOut.address} onChange={(e) => setOptOut({ ...optOut, address: e.target.value })} />
          </div>
          <button type="button" className={secondaryBtn} disabled={busy === 'optout' || optOut.address.trim().length < 5} onClick={saveOptOut}>Add</button>
        </div>
      </div>

      {result && <p data-testid="workflow-activity-result" className="text-sm text-slate-700 dark:text-slate-200 break-words">{result}</p>}

      <div className={card}>
        <div className="flex items-center justify-between gap-2 mb-3">
          <p className="text-sm font-bold text-slate-800 dark:text-slate-100">People in the workflow</p>
          <button type="button" className={secondaryBtn} onClick={() => void load()} disabled={loading}><RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />Refresh</button>
        </div>
        {!loading && runs.length === 0 ? <p className="text-sm text-slate-500">Nobody yet. Upload a list, send an event, or start a test.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-slate-500"><tr><th className="py-1.5 pr-3">Person</th><th className="pr-3">Status</th><th className="pr-3">Step</th><th className="pr-3">Started by</th><th className="pr-3">Next</th><th /></tr></thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="py-1.5 pr-3 max-w-[200px] truncate">{r.name ? `${r.name} · ` : ''}{r.contactKey}</td>
                    <td className="pr-3"><span className={`rounded-full px-2 py-0.5 font-semibold ${STATUS_TONE[r.status] || ''}`}>{r.status}{r.outcome ? ` · ${r.outcome.replace(/_/g, ' ')}` : ''}</span></td>
                    <td className="pr-3 max-w-[160px] truncate">{nodeLabel(r.nodeId)}</td>
                    <td className="pr-3">{r.triggerType.replace('_', ' ')}</td>
                    <td className="pr-3 whitespace-nowrap">{['pending', 'waiting', 'running'].includes(r.status) ? fmt(r.nextRunAt) : fmt(r.updatedAt)}</td>
                    <td>{['pending', 'waiting', 'running'].includes(r.status) && <button type="button" aria-label="Stop" className="p-1 text-slate-400 hover:text-red-600" disabled={busy === r.id} onClick={() => stop(r.id)}><Square className="w-3.5 h-3.5" /></button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className={card}>
        <p className="text-sm font-bold text-slate-800 dark:text-slate-100 mb-3">Activity log</p>
        {!loading && events.length === 0 ? <p className="text-sm text-slate-500">Nothing has happened yet.</p> : (
          <ul className="space-y-1.5" data-testid="workflow-events">
            {events.map((e) => (
              <li key={e.id} className="flex gap-3 text-xs">
                <span className="shrink-0 w-[92px] text-slate-400">{fmt(e.createdAt)}</span>
                <span className={`min-w-0 break-words ${e.status === 'failed' ? 'text-red-600' : e.status === 'skipped' ? 'text-amber-700' : 'text-slate-700 dark:text-slate-200'}`}>{e.message}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
