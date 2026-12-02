import React, { useCallback, useEffect, useState } from 'react';
import { adminFetch } from '../lib/api';
import { hasArrays, hasNumbers, isRecord, UNEXPECTED_ANSWER } from '../lib/shape';
import { fmtDateTime } from '../lib/format';
import { useAuth } from '../context/AuthContext';
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Inbox, Plus, Save, Search, Trash2 } from 'lucide-react';

/** Website chatbot: switches, cost caps, owner answers, daily totals; and the Website leads page. */

interface Settings {
  enabled: boolean;
  voiceEnabled: boolean;
  textPerVisitorPerHour: number;
  textPerDay: number;
  voiceMaxSeconds: number;
  voicePerVisitorPerDay: number;
  voiceMinutesPerDay: number;
  maxConcurrentVoice: number;
  voiceName: string;
  extraKnowledge: Array<{ q: string; a: string }>;
}
interface Overview {
  settings: Settings;
  defaults: Settings;
  voices: string[];
  keyConfigured: boolean;
  dedicatedKey: boolean;
  liveVoiceChats: number;
  daily: Array<{ day: string; textMessages: number; voiceSessions: number; voiceMinutes: number; leads: number }>;
  updatedBy: string | null;
  updatedAt: string | null;
}

type LeadPage = { total: number; pageSize: number; leads: Lead[]; counts: Record<string, number> };

const card = 'bg-zinc-50 border border-zinc-200 rounded-2xl p-5 min-w-0';
const input = 'w-full px-3 py-1.5 bg-zinc-100 border border-zinc-200 rounded-xl text-xs text-black focus:outline-none focus:border-zinc-500 disabled:opacity-60';

const NUMBERS: Array<{ key: keyof Settings; label: string; hint: string }> = [
  { key: 'textPerVisitorPerHour', label: 'Text messages per visitor per hour', hint: '1-500' },
  { key: 'textPerDay', label: 'Text messages per day (all visitors)', hint: '0-100,000' },
  { key: 'voiceMaxSeconds', label: 'Longest voice chat (seconds)', hint: '30-900' },
  { key: 'voicePerVisitorPerDay', label: 'Voice chats per visitor per day', hint: '0-100' },
  { key: 'voiceMinutesPerDay', label: 'Voice minutes per day (all visitors)', hint: '0-10,000' },
  { key: 'maxConcurrentVoice', label: 'Voice chats at the same time', hint: '0-20' },
];

export const SiteChatSettingsPanel: React.FC<{ days: number }> = ({ days }) => {
  const { hasPermission } = useAuth();
  const canEdit = hasPermission('settings:manage' as any);
  const [data, setData] = useState<Overview | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await adminFetch<{ data: Overview }>(`/api/v2/admin/site-chat?days=${days}`);
      // Shape check (tester audit 2026-12-02): a partial answer is an error box, not a crash.
      if (!hasArrays(r.data, 'daily', 'voices') || !isRecord(r.data.settings) || !isRecord(r.data.defaults)) { setError(UNEXPECTED_ANSWER); return; }
      setData(r.data);
      setDraft(r.data.settings);
    } catch (e: any) {
      setError(e.message || 'Could not load the chatbot settings');
    }
  }, [days]);
  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setMsg(null);
    try {
      await adminFetch('/api/v2/admin/site-chat/settings', { method: 'PUT', body: JSON.stringify({ settings: draft, reason }) });
      setMsg({ ok: true, text: 'Saved. The website uses the new settings within 30 seconds.' });
      setReason('');
      await load();
    } catch (e: any) {
      setMsg({ ok: false, text: e.message || 'Could not save' });
    } finally {
      setBusy(false);
    }
  };

  if (error) return <div className="p-4 rounded-xl bg-zinc-100 border border-zinc-300 text-black text-xs flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-red-600" />{error}</div>;
  if (!data || !draft) return null;
  const totals = data.daily.reduce((a, d) => ({ t: a.t + d.textMessages, v: a.v + d.voiceSessions, m: a.m + d.voiceMinutes, l: a.l + d.leads }), { t: 0, v: 0, m: 0, l: 0 });

  return (
    <div className="space-y-4">
      {!data.keyConfigured && (
        <div className="p-4 rounded-xl bg-amber-50/40 border border-amber-200 text-amber-800 text-xs flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>No Gemini key is set on the server, so the website assistant is hidden. Set WEBSITE_CHAT_GEMINI_API_KEY (recommended: a key from the Google account that should pay for it) or GEMINI_API_KEY on Render.</span>
        </div>
      )}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {[
          ['Status', draft.enabled ? (draft.voiceEnabled ? 'On (text + voice)' : 'On (text only)') : 'Off'],
          ['Text messages', totals.t.toLocaleString()],
          ['Voice chats', `${totals.v.toLocaleString()} · ${totals.m.toLocaleString()} min`],
          ['Leads', totals.l.toLocaleString()],
          ['Voice chats now', String(data.liveVoiceChats)],
        ].map(([k, v]) => (
          <div key={k} className={card}>
            <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-600">{k}</div>
            <div className="text-lg font-bold font-mono text-black mt-1 break-words">{v}</div>
          </div>
        ))}
      </div>
      <p className="text-[11px] text-zinc-500">
        Period totals from the chatbot's own counters (IST days). Key: {data.dedicatedKey ? 'dedicated website key (WEBSITE_CHAT_GEMINI_API_KEY)' : 'shared platform key (GEMINI_API_KEY)'}.
      </p>

      <div className={card}>
        <h3 className="text-xs font-bold text-black uppercase font-mono mb-1">Switches and cost caps</h3>
        <p className="text-[11px] text-zinc-600 mb-4">Every visitor's use costs Gemini tokens on Claritiy's key. Caps stop the assistant politely when reached (it then offers the contact form).
          {data.updatedAt && ` Last changed ${fmtDateTime(data.updatedAt)} by ${data.updatedBy}.`}</p>
        <div className="flex flex-wrap gap-4 mb-4">
          {(['enabled', 'voiceEnabled'] as const).map((k) => (
            <label key={k} className="inline-flex items-center gap-2 text-xs text-zinc-800">
              <input type="checkbox" disabled={!canEdit} checked={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.checked })} className="h-4 w-4" />
              {k === 'enabled' ? 'Assistant on the website' : 'Voice chat'}
            </label>
          ))}
          <label className="inline-flex items-center gap-2 text-xs text-zinc-800">
            Voice
            <select disabled={!canEdit} value={draft.voiceName} onChange={(e) => setDraft({ ...draft, voiceName: e.target.value })} aria-label="Assistant voice"
              className="px-2 py-1 bg-zinc-100 border border-zinc-200 rounded-lg text-xs text-black">
              {data.voices.map((v) => <option key={v} value={v}>{v}{v === data.defaults.voiceName ? ' (default)' : ''}</option>)}
            </select>
          </label>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {NUMBERS.map((n) => (
            <label key={n.key} className="text-[11px] text-zinc-600 space-y-1">
              <span>{n.label} <span className="text-zinc-400">({n.hint}; default {String(data.defaults[n.key])})</span></span>
              <input type="number" disabled={!canEdit} value={String(draft[n.key])} onChange={(e) => setDraft({ ...draft, [n.key]: Number(e.target.value) })} className={input} aria-label={n.label} />
            </label>
          ))}
        </div>
      </div>

      <div className={card}>
        <h3 className="text-xs font-bold text-black uppercase font-mono mb-1">Your own answers</h3>
        <p className="text-[11px] text-zinc-600 mb-3">The assistant answers from the website's pages. Add a question and answer here to cover something the website does not say (up to 50). They are searched like website pages.</p>
        <div className="space-y-3">
          {draft.extraKnowledge.map((e, i) => (
            <div key={i} className="grid grid-cols-1 lg:grid-cols-[1fr_2fr_auto] gap-2 items-start">
              <input disabled={!canEdit} value={e.q} maxLength={300} placeholder="Question" aria-label={`Question ${i + 1}`} className={input}
                onChange={(ev) => setDraft({ ...draft, extraKnowledge: draft.extraKnowledge.map((x, j) => (j === i ? { ...x, q: ev.target.value } : x)) })} />
              <textarea disabled={!canEdit} value={e.a} maxLength={2000} rows={2} placeholder="Answer" aria-label={`Answer ${i + 1}`} className={`${input} resize-y`}
                onChange={(ev) => setDraft({ ...draft, extraKnowledge: draft.extraKnowledge.map((x, j) => (j === i ? { ...x, a: ev.target.value } : x)) })} />
              {canEdit && (
                <button onClick={() => setDraft({ ...draft, extraKnowledge: draft.extraKnowledge.filter((_, j) => j !== i) })} className="p-2 rounded-lg border border-zinc-200 text-zinc-600 hover:text-black" aria-label={`Remove answer ${i + 1}`}>
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
          {draft.extraKnowledge.length === 0 && <p className="text-xs text-zinc-500">No extra answers yet.</p>}
          {canEdit && draft.extraKnowledge.length < 50 && (
            <button onClick={() => setDraft({ ...draft, extraKnowledge: [...draft.extraKnowledge, { q: '', a: '' }] })} className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-xl border border-zinc-300 text-zinc-800 hover:bg-zinc-100">
              <Plus className="h-3.5 w-3.5" /> Add an answer
            </button>
          )}
        </div>
      </div>

      {canEdit ? (
        <div className="flex flex-wrap gap-2 items-center">
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for the change (required)" aria-label="Reason for the chatbot change" className={`${input} flex-1 min-w-[12rem] w-auto`} />
          <button onClick={save} disabled={busy || reason.trim().length < 3} className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-black text-white text-xs font-semibold disabled:opacity-40">
            <Save className="h-3.5 w-3.5" /> {busy ? 'Saving…' : 'Save chatbot settings'}
          </button>
          {msg && <span className={`text-xs ${msg.ok ? 'text-emerald-600' : 'text-red-600'}`}>{msg.text}</span>}
        </div>
      ) : (
        <p className="text-[11px] text-zinc-500">Only staff with the Settings permission can change the chatbot.</p>
      )}
    </div>
  );
};

interface Lead {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  company: string | null;
  message: string | null;
  preferredTime: string | null;
  channel: string;
  status: 'new' | 'contacted' | 'closed';
  consentVersion: string;
  consentAt: string;
  notifiedAt: string | null;
  createdAt: string;
}

export const LeadsPage: React.FC = () => {
  const { hasPermission } = useAuth();
  const canEdit = hasPermission('customers:edit' as any);
  const [status, setStatus] = useState<'all' | Lead['status']>('new');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<LeadPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Lead | null>(null);
  const [delReason, setDelReason] = useState('');

  useEffect(() => { const t = setTimeout(() => { setQuery(q.trim()); setPage(1); }, 350); return () => clearTimeout(t); }, [q]);
  const load = useCallback(async () => {
    setError(null);
    const p = new URLSearchParams({ page: String(page), pageSize: '25' });
    if (status !== 'all') p.set('status', status);
    if (query) p.set('q', query);
    try {
      const r = await adminFetch<{ data: LeadPage }>(`/api/v2/admin/site-chat/leads?${p}`);
      if (hasArrays(r.data, 'leads') && isRecord(r.data.counts) && hasNumbers(r.data, 'total', 'pageSize')) setData(r.data);
      else { setData(null); setError(UNEXPECTED_ANSWER); }
    } catch (e: any) {
      setError(e.message || 'Could not load leads');
    }
  }, [page, status, query]);
  useEffect(() => { void load(); }, [load]);

  const setLeadStatus = async (lead: Lead, s: Lead['status']) => {
    setData((d) => d && { ...d, leads: d.leads.map((l) => (l.id === lead.id ? { ...l, status: s } : l)) });
    try {
      await adminFetch(`/api/v2/admin/site-chat/leads/${lead.id}`, { method: 'PATCH', body: JSON.stringify({ status: s }) });
    } catch (e: any) {
      setError(e.message || 'Could not update the lead');
      void load();
    }
  };
  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await adminFetch(`/api/v2/admin/site-chat/leads/${deleting.id}`, { method: 'DELETE', body: JSON.stringify({ reason: delReason }) });
      setDeleting(null);
      setDelReason('');
      void load();
    } catch (e: any) {
      setError(e.message || 'Could not delete the lead');
    }
  };
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const tabs: Array<['all' | Lead['status'], string]> = [['new', 'New'], ['contacted', 'Contacted'], ['closed', 'Closed'], ['all', 'All']];

  return (
    <div className="space-y-5 max-w-full">
      <div>
        <h1 className="text-xl font-bold text-black flex items-center gap-2"><Inbox className="h-5 w-5" /> Website leads</h1>
        <p className="text-xs text-zinc-600 mt-1">Visitors who asked the website assistant to contact them, with their consent. Deleted automatically 12 months after the last update; delete at once when someone asks (DPDP).</p>
      </div>
      <div className="flex flex-col sm:flex-row gap-3 sm:items-center justify-between">
        <div className="flex gap-1 overflow-x-auto" role="tablist">
          {tabs.map(([k, l]) => (
            <button key={k} role="tab" aria-selected={status === k} onClick={() => { setStatus(k); setPage(1); }}
              className={`px-3 py-1.5 rounded-xl text-xs whitespace-nowrap border ${status === k ? 'bg-black text-white border-black' : 'border-zinc-200 text-zinc-700 hover:bg-zinc-100'}`}>
              {l}{k !== 'all' && data ? ` (${data.counts[k] ?? 0})` : ''}
            </button>
          ))}
        </div>
        <div className="w-full sm:w-64 relative">
          <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, phone, email, company" aria-label="Search leads"
            className="w-full pl-8 pr-3 py-1.5 bg-zinc-100 border border-zinc-200 rounded-xl text-xs text-black placeholder-zinc-500 focus:outline-none" />
        </div>
      </div>
      {error && <div className="p-3 rounded-xl bg-zinc-100 border border-zinc-300 text-black text-xs flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-red-600" />{error}</div>}
      <div className="bg-zinc-50 border border-zinc-200 rounded-2xl overflow-x-auto">
        <table className="w-full text-left text-xs text-zinc-700 min-w-[820px]">
          <thead className="bg-white text-[11px] uppercase tracking-wider text-zinc-600 font-mono border-b border-zinc-200">
            <tr><th className="px-4 py-3">Person</th><th className="px-4 py-3">Contact</th><th className="px-4 py-3">Message</th><th className="px-4 py-3">Received</th><th className="px-4 py-3">Status</th><th className="px-4 py-3" /></tr>
          </thead>
          <tbody className="divide-y divide-zinc-200/60">
            {!data && !error && <tr><td colSpan={6} className="text-center py-10 text-zinc-500">Loading…</td></tr>}
            {data && data.leads.length === 0 && <tr><td colSpan={6} className="text-center py-10 text-zinc-500">No leads here yet.</td></tr>}
            {data?.leads.map((l) => (
              <tr key={l.id} className="align-top">
                <td className="px-4 py-3 min-w-0">
                  <div className="text-zinc-900 font-medium break-words">{l.name}</div>
                  {l.company && <div className="text-[11px] text-zinc-500 break-words">{l.company}</div>}
                  <div className="text-[10px] text-zinc-400 mt-1">via {l.channel === 'voice' ? 'voice chat' : 'text chat'}</div>
                </td>
                <td className="px-4 py-3 font-mono text-[11px] break-all">
                  {l.phone && <div><a className="underline" href={`tel:${l.phone}`}>{l.phone}</a></div>}
                  {l.email && <div><a className="underline" href={`mailto:${l.email}`}>{l.email}</a></div>}
                </td>
                <td className="px-4 py-3 max-w-[22rem] whitespace-pre-wrap break-words text-zinc-700">
                  {l.message || <span className="text-zinc-400">—</span>}
                  {l.preferredTime && <div className="mt-1 text-[11px] text-emerald-700">Best time: {l.preferredTime}</div>}
                </td>
                <td className="px-4 py-3 text-[11px]">
                  <div>{fmtDateTime(l.createdAt)}</div>
                  <div className="text-zinc-500 inline-flex items-center gap-1 mt-1" title={`Consent ${l.consentVersion} at ${fmtDateTime(l.consentAt)}`}><CheckCircle2 className="h-3 w-3 text-emerald-600" /> consent</div>
                  {!l.notifiedAt && <div className="text-amber-600 mt-1">email not sent</div>}
                </td>
                <td className="px-4 py-3">
                  <select disabled={!canEdit} value={l.status} onChange={(e) => void setLeadStatus(l, e.target.value as Lead['status'])} aria-label={`Status of ${l.name}`}
                    className="px-2 py-1 bg-zinc-100 border border-zinc-200 rounded-lg text-xs text-black">
                    <option value="new">New</option><option value="contacted">Contacted</option><option value="closed">Closed</option>
                  </select>
                </td>
                <td className="px-4 py-3 text-right">
                  {canEdit && <button onClick={() => setDeleting(l)} className="p-1.5 rounded-lg border border-zinc-200 text-zinc-600 hover:text-red-600" aria-label={`Delete ${l.name}`}><Trash2 className="h-3.5 w-3.5" /></button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data && data.total > data.pageSize && (
        <div className="flex items-center justify-end gap-2 text-xs text-zinc-600">
          <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="p-1.5 rounded-lg border border-zinc-200 disabled:opacity-40" aria-label="Previous page"><ChevronLeft className="h-3.5 w-3.5" /></button>
          <span>Page {page} of {pages}</span>
          <button disabled={page >= pages} onClick={() => setPage((p) => p + 1)} className="p-1.5 rounded-lg border border-zinc-200 disabled:opacity-40" aria-label="Next page"><ChevronRight className="h-3.5 w-3.5" /></button>
        </div>
      )}
      {deleting && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" role="dialog" aria-label="Delete lead">
          <div className="bg-zinc-50 border border-zinc-200 rounded-2xl p-5 w-full max-w-md space-y-3">
            <h3 className="text-sm font-bold text-black">Delete {deleting.name}'s details?</h3>
            <p className="text-xs text-zinc-600">This removes the lead for good (use it when the person asks to be deleted). The audit log records that a lead was deleted, not its contents.</p>
            <input value={delReason} onChange={(e) => setDelReason(e.target.value)} placeholder="Reason (required)" aria-label="Reason for deleting" className={input} />
            <div className="flex justify-end gap-2">
              <button onClick={() => { setDeleting(null); setDelReason(''); }} className="px-3 py-1.5 rounded-xl border border-zinc-300 text-xs text-zinc-800">Cancel</button>
              <button onClick={() => void confirmDelete()} disabled={delReason.trim().length < 3} className="px-3 py-1.5 rounded-xl bg-red-600 text-white text-xs font-semibold disabled:opacity-40">Delete</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
