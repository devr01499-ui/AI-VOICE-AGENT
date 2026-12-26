import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { adminFetch } from '../lib/api';
import { hasArrays, hasNumbers, isRecord, UNEXPECTED_ANSWER } from '../lib/shape';
import { fmtDateTime } from '../lib/format';
import { useAuth } from '../context/AuthContext';
import { SiteChatSettingsPanel } from './SiteChatAdmin';
import { AlertTriangle, ArrowLeft, Bot, ChevronLeft, ChevronRight, RefreshCw, Save, Search, Sparkles, Users } from 'lucide-react';

/** Gemini (AI) usage: overall, per account, website chatbot, and the price list used for cost estimates. */

interface Agg {
  inputTokens: number;
  outputTokens: number;
  audioInputTokens: number;
  audioOutputTokens: number;
  totalTokens: number;
  requests: number;
  estimatedRequests: number;
  platformTokens: number;
  customerKeyTokens: number;
  costUsd: number | null;
  unpricedModels: string[];
}
interface Overview {
  days: number;
  since: string;
  total: Agg;
  bySource: Array<Agg & { source: string }>;
  byModel: Array<Agg & { model: string; priced: boolean }>;
  byDay: Array<Agg & { day: string }>;
}
interface Rate { inputPerM: number; outputPerM: number; audioInputPerM?: number | null; audioOutputPerM?: number | null }
interface OverviewResponse extends Overview {
  chatbot: { total: Agg; byDay: Array<Agg & { day: string }>; bySource: Array<Agg & { source: string }> };
  pricing: { rates: Record<string, Rate>; updatedBy: string | null; updatedAt: string | null };
}
interface AccountRow extends Agg { userId: string; email: string | null; fullName: string | null; accountType: string | null; deleted: boolean }

// Shape checks: the page renders an answer only when it has every field read below (tester audit 2026-12-02).
const isAgg = (a: unknown): a is Agg => isRecord(a) && Array.isArray(a.unpricedModels);
const isOverview = (d: unknown): d is Overview => hasArrays(d, 'bySource', 'byModel', 'byDay') && isAgg(d.total);
const isOverviewResponse = (d: unknown): d is OverviewResponse =>
  isOverview(d) && hasArrays((d as any).chatbot, 'byDay', 'bySource') && isAgg((d as any).chatbot.total)
  && isRecord((d as any).pricing) && isRecord((d as any).pricing.rates);
const isAccountDetail = (d: unknown): boolean => isOverview(d) && Array.isArray((d as any).recent);
const isAccountPage = (d: unknown): d is { total: number; pageSize: number; accounts: AccountRow[] } =>
  hasArrays(d, 'accounts') && hasNumbers(d, 'total', 'pageSize') && d.accounts.every(isAgg);

const SOURCE_LABELS: Record<string, string> = {
  voice_call: 'Phone calls (voice)',
  browser_test: 'Browser test calls',
  call_report: 'Call reports & analysis',
  prompt_coach: 'Prompt Coach',
  test_lab: 'Test Lab',
  agent_builder: 'Agent builder & chat preview',
  kb_indexing: 'Knowledge base indexing',
  kb_search: 'Knowledge base search',
  website_chat_text: 'Website chatbot (text)',
  website_chat_voice: 'Website chatbot (voice)',
  flow_assistant: 'Flow builder AI assistant',
  other: 'Other',
};
const label = (s: string) => SOURCE_LABELS[s] || s;

export function fmtTokens(n: number | null | undefined): string {
  const v = Number(n || 0);
  if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)}B`;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 10_000) return `${Math.round(v / 1000)}K`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}K`;
  return String(v);
}
export function fmtUsd(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  if (n > 0 && n < 0.01) return '< $0.01';
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const card = 'bg-zinc-50 border border-zinc-200 rounded-2xl p-5 shadow-sm min-w-0';
const BAR = 'bg-sky-400';

const Kpi: React.FC<{ title: string; value: string; note?: string; tone?: 'warn' }> = ({ title, value, note, tone }) => (
  <div className={card}>
    <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-600 mb-2">{title}</div>
    <div className={`text-2xl font-bold font-mono ${tone === 'warn' ? 'text-amber-700' : 'text-black'}`}>{value}</div>
    {note && <p className="mt-1.5 text-[11px] text-zinc-500 leading-relaxed break-words">{note}</p>}
  </div>
);

/** Daily tokens: one series, one hue, hover tooltip per bar, table available below. */
const DailyBars: React.FC<{ rows: Array<Agg & { day: string }>; title: string }> = ({ rows, title }) => {
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const max = Math.max(1, ...rows.map((r) => r.totalTokens));
  const h = hover !== null ? rows[hover] : null;
  return (
    <div className={card}>
      <div className="flex items-center justify-between gap-3 mb-3">
        <h3 className="text-xs font-bold text-black uppercase font-mono">{title}</h3>
        <button onClick={() => setShowTable((v) => !v)} className="text-[11px] text-zinc-600 hover:text-black underline underline-offset-2">
          {showTable ? 'Show chart' : 'Show as table'}
        </button>
      </div>
      {showTable ? (
        <div className="max-h-72 overflow-auto">
          <table className="w-full text-xs text-zinc-700">
            <thead className="text-[11px] uppercase text-zinc-600 font-mono"><tr><th className="text-left py-1.5">Day (IST)</th><th className="text-right">Tokens</th><th className="text-right">Requests</th><th className="text-right">Est. cost</th></tr></thead>
            <tbody>{rows.slice().reverse().map((r) => (
              <tr key={r.day} className="border-t border-zinc-200/60"><td className="py-1.5 font-mono">{r.day}</td><td className="text-right font-mono">{fmtTokens(r.totalTokens)}</td><td className="text-right font-mono">{r.requests.toLocaleString()}</td><td className="text-right font-mono">{fmtUsd(r.costUsd)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      ) : (
        <>
          <div className="h-5 text-[11px] text-zinc-700 font-mono" aria-live="polite">
            {h ? `${h.day}: ${fmtTokens(h.totalTokens)} tokens · ${h.requests.toLocaleString()} requests · ${fmtUsd(h.costUsd)}` : 'Hover a bar for the day'}
          </div>
          <div className="flex items-end gap-[2px] h-36 mt-1" onMouseLeave={() => setHover(null)} role="img" aria-label={`${title}: tokens per day`}>
            {rows.map((r, i) => (
              <div key={r.day} className="flex-1 h-full flex items-end cursor-default" onMouseEnter={() => setHover(i)}>
                <div
                  className={`w-full rounded-t ${BAR} ${hover === i ? 'opacity-100' : 'opacity-80'}`}
                  style={{ height: r.totalTokens ? `${Math.max(2, (r.totalTokens / max) * 100)}%` : '0%' }}
                />
              </div>
            ))}
          </div>
          <div className="flex justify-between text-[10px] text-zinc-500 font-mono mt-1.5">
            <span>{rows[0]?.day}</span><span>{rows[rows.length - 1]?.day}</span>
          </div>
        </>
      )}
    </div>
  );
};

/** Horizontal bars for a breakdown (magnitude, one hue); numbers in text colour. */
const Breakdown: React.FC<{ title: string; rows: Array<{ key: string; name: string; agg: Agg; note?: string }> }> = ({ title, rows }) => {
  const max = Math.max(1, ...rows.map((r) => r.agg.totalTokens));
  return (
    <div className={card}>
      <h3 className="text-xs font-bold text-black uppercase font-mono mb-3">{title}</h3>
      {rows.length === 0 ? <p className="text-xs text-zinc-500">No usage in this period.</p> : (
        <ul className="space-y-3">
          {rows.map((r) => (
            <li key={r.key} className="min-w-0">
              <div className="flex items-baseline justify-between gap-3 text-xs">
                <span className="text-zinc-800 truncate" title={r.name}>{r.name}</span>
                <span className="font-mono text-zinc-700 shrink-0">{fmtTokens(r.agg.totalTokens)} · {fmtUsd(r.agg.costUsd)}</span>
              </div>
              <div className="h-1.5 bg-zinc-100 rounded mt-1.5 overflow-hidden">
                <div className={`h-full rounded ${BAR}`} style={{ width: `${(r.agg.totalTokens / max) * 100}%` }} />
              </div>
              <div className="text-[10px] text-zinc-500 mt-1 font-mono">
                {r.agg.requests.toLocaleString()} requests
                {r.agg.customerKeyTokens > 0 && ` · ${fmtTokens(r.agg.customerKeyTokens)} on customers' own keys`}
                {r.agg.estimatedRequests > 0 && ` · ${r.agg.estimatedRequests.toLocaleString()} estimated`}
                {r.note && ` · ${r.note}`}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

const UsageBody: React.FC<{ data: Overview }> = ({ data }) => {
  const t = data.total;
  const unpriced = t.unpricedModels.length > 0;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Kpi title="Tokens used" value={fmtTokens(t.totalTokens)} note={`${fmtTokens(t.inputTokens)} in · ${fmtTokens(t.outputTokens)} out`} />
        <Kpi
          title="Est. cost on Claritiy's key"
          value={unpriced ? 'Set prices' : fmtUsd(t.costUsd)}
          tone={unpriced ? 'warn' : undefined}
          note={unpriced ? `No price for: ${t.unpricedModels.join(', ')}. Add it under Price list.` : 'Estimate from your price list. Google\'s bill is final.'}
        />
        <Kpi title="On Claritiy's key" value={fmtTokens(t.platformTokens)} note={`${fmtTokens(t.customerKeyTokens)} on customers' own keys (not our cost)`} />
        <Kpi title="Requests" value={t.requests.toLocaleString()} note={t.estimatedRequests ? `${t.estimatedRequests.toLocaleString()} estimated (no count from Google)` : 'All counts reported by Google'} />
      </div>
      <DailyBars rows={data.byDay} title="Tokens per day" />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Breakdown title="By feature" rows={data.bySource.map((s) => ({ key: s.source, name: label(s.source), agg: s }))} />
        <Breakdown title="By model" rows={data.byModel.map((m) => ({ key: m.model, name: m.model, agg: m, note: m.priced ? undefined : 'no price set' }))} />
      </div>
    </div>
  );
};

const AccountDetail: React.FC<{ id: string; days: number; onBack: () => void; onOpenCustomer?: (id: string) => void }> = ({ id, days, onBack, onOpenCustomer }) => {
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    adminFetch<{ data: any }>(`/api/v2/admin/ai-usage/accounts/${encodeURIComponent(id)}?days=${days}`)
      .then((r) => { if (!live) return; if (isAccountDetail(r.data)) setData(r.data); else setError(UNEXPECTED_ANSWER); })
      .catch((e) => { if (live) setError(e.message || 'Could not load this account'); });
    return () => { live = false; };
  }, [id, days]);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <button onClick={onBack} className="inline-flex items-center gap-1.5 text-xs text-zinc-700 hover:text-black"><ArrowLeft className="h-3.5 w-3.5" /> All accounts</button>
        {data?.account && (
          <>
            <span className="text-sm font-semibold text-black break-all">{data.account.fullName || data.account.email}</span>
            <span className="text-xs text-zinc-600 break-all">{data.account.email}</span>
            {onOpenCustomer && <button onClick={() => onOpenCustomer(id)} className="ml-auto text-xs px-3 py-1.5 rounded-xl border border-zinc-300 text-zinc-800 hover:bg-zinc-100">Open customer</button>}
          </>
        )}
      </div>
      {error && <ErrorBox message={error} />}
      {!data && !error && <Loading />}
      {data && (
        <>
          <UsageBody data={data} />
          <div className={card}>
            <h3 className="text-xs font-bold text-black uppercase font-mono mb-3">Latest records</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-zinc-700 min-w-[640px]">
                <thead className="text-[11px] uppercase text-zinc-600 font-mono"><tr><th className="text-left py-1.5">When</th><th className="text-left">Feature</th><th className="text-left">Model</th><th className="text-left">Key</th><th className="text-right">Tokens</th><th className="text-right">Requests</th></tr></thead>
                <tbody>{data.recent.map((r: any) => (
                  <tr key={r.id} className="border-t border-zinc-200/60">
                    <td className="py-1.5 font-mono">{fmtDateTime(r.createdAt)}</td>
                    <td>{label(r.source)}</td>
                    <td className="font-mono">{r.model}</td>
                    <td>{r.keyOwner === 'customer' ? 'Their own key' : 'Claritiy'}</td>
                    <td className="text-right font-mono">{fmtTokens(r.totalTokens)}{r.estimated ? ' (est.)' : ''}</td>
                    <td className="text-right font-mono">{r.requests}</td>
                  </tr>
                ))}</tbody>
              </table>
              {data.recent.length === 0 && <p className="text-xs text-zinc-500 py-3">No records in this period.</p>}
            </div>
          </div>
        </>
      )}
    </div>
  );
};

const AccountsTab: React.FC<{ days: number; onSelect: (id: string) => void }> = ({ days, onSelect }) => {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ total: number; pageSize: number; accounts: AccountRow[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { const t = setTimeout(() => { setQuery(q.trim()); setPage(1); }, 350); return () => clearTimeout(t); }, [q]);
  useEffect(() => {
    let live = true;
    setError(null);
    const params = new URLSearchParams({ days: String(days), page: String(page), pageSize: '25' });
    if (query) params.set('q', query);
    adminFetch<{ data: any }>(`/api/v2/admin/ai-usage/accounts?${params}`)
      .then((r) => { if (!live) return; if (isAccountPage(r.data)) setData(r.data); else { setData(null); setError(UNEXPECTED_ANSWER); } })
      .catch((e) => { if (live) setError(e.message || 'Could not load accounts'); });
    return () => { live = false; };
  }, [days, page, query]);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <div className="bg-zinc-50 border border-zinc-200 rounded-2xl overflow-hidden">
      <div className="p-4 border-b border-zinc-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-xs font-bold text-black uppercase font-mono">Accounts by AI usage</h3>
          <p className="text-[11px] text-zinc-600">Every customer account that used Gemini in this period. Click one for its breakdown.</p>
        </div>
        <div className="w-full sm:w-64 relative">
          <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Email, name or account id" aria-label="Search accounts"
            className="w-full pl-8 pr-3 py-1.5 bg-zinc-100 border border-zinc-200 rounded-xl text-xs text-black placeholder-zinc-500 focus:outline-none focus:border-zinc-500" />
        </div>
      </div>
      {error && <div className="p-4"><ErrorBox message={error} /></div>}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs text-zinc-700 min-w-[720px]">
          <thead className="bg-white text-[11px] uppercase tracking-wider text-zinc-600 font-mono border-b border-zinc-200">
            <tr><th className="px-5 py-3">Account</th><th className="px-4 py-3 text-right">Tokens</th><th className="px-4 py-3 text-right">On their own key</th><th className="px-4 py-3 text-right">Requests</th><th className="px-4 py-3 text-right">Est. cost (our key)</th></tr>
          </thead>
          <tbody className="divide-y divide-zinc-200/60">
            {!data && !error && <tr><td colSpan={5}><Loading /></td></tr>}
            {data && data.accounts.length === 0 && <tr><td colSpan={5} className="text-center py-10 text-zinc-500">No account used AI in this period{query ? ' matching the search' : ''}.</td></tr>}
            {data?.accounts.map((a) => (
              <tr key={a.userId} onClick={() => onSelect(a.userId)} className="hover:bg-zinc-100/40 cursor-pointer">
                <td className="px-5 py-3 min-w-0">
                  <div className="text-zinc-900 font-medium break-all">{a.deleted ? 'Deleted account' : (a.fullName || a.email)}</div>
                  <div className="text-[11px] text-zinc-500 break-all">{a.email || a.userId}</div>
                </td>
                <td className="px-4 py-3 text-right font-mono">{fmtTokens(a.totalTokens)}</td>
                <td className="px-4 py-3 text-right font-mono">{fmtTokens(a.customerKeyTokens)}</td>
                <td className="px-4 py-3 text-right font-mono">{a.requests.toLocaleString()}</td>
                <td className="px-4 py-3 text-right font-mono">{a.unpricedModels.length ? 'Set prices' : fmtUsd(a.costUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data && data.total > data.pageSize && (
        <div className="flex items-center justify-end gap-2 p-3 border-t border-zinc-200 text-xs text-zinc-600">
          <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="p-1.5 rounded-lg border border-zinc-200 disabled:opacity-40" aria-label="Previous page"><ChevronLeft className="h-3.5 w-3.5" /></button>
          <span>Page {page} of {pages}</span>
          <button disabled={page >= pages} onClick={() => setPage((p) => p + 1)} className="p-1.5 rounded-lg border border-zinc-200 disabled:opacity-40" aria-label="Next page"><ChevronRight className="h-3.5 w-3.5" /></button>
        </div>
      )}
    </div>
  );
};

const PriceListTab: React.FC<{ pricing: OverviewResponse['pricing']; models: string[]; canEdit: boolean; onSaved: () => void }> = ({ pricing, models, canEdit, onSaved }) => {
  const allModels = useMemo(() => Array.from(new Set([...Object.keys(pricing.rates), ...models])).sort(), [pricing.rates, models]);
  type Draft = Record<string, { inputPerM: string; outputPerM: string; audioInputPerM: string; audioOutputPerM: string }>;
  const initial = useCallback((): Draft => Object.fromEntries(allModels.map((m) => {
    const r = pricing.rates[m];
    const s = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v));
    return [m, { inputPerM: s(r?.inputPerM), outputPerM: s(r?.outputPerM), audioInputPerM: s(r?.audioInputPerM), audioOutputPerM: s(r?.audioOutputPerM) }];
  })), [allModels, pricing.rates]);
  const [draft, setDraft] = useState<Draft>(initial);
  const [newModel, setNewModel] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => setDraft(initial()), [initial]);

  const save = async () => {
    setMsg(null);
    const rates: Record<string, Rate> = {};
    for (const [m, d] of Object.entries(draft)) {
      if (!d.inputPerM && !d.outputPerM && !d.audioInputPerM && !d.audioOutputPerM) continue;
      const toNum = (v: string) => (v.trim() === '' ? null : Number(v));
      rates[m] = { inputPerM: Number(d.inputPerM), outputPerM: Number(d.outputPerM), audioInputPerM: toNum(d.audioInputPerM), audioOutputPerM: toNum(d.audioOutputPerM) };
    }
    setBusy(true);
    try {
      await adminFetch('/api/v2/admin/ai-usage/pricing', { method: 'PUT', body: JSON.stringify({ rates, reason }) });
      setMsg({ ok: true, text: 'Price list saved. Costs are recalculated for every period.' });
      setReason('');
      onSaved();
    } catch (e: any) {
      setMsg({ ok: false, text: e.message || 'Could not save' });
    } finally {
      setBusy(false);
    }
  };
  const field = (m: string, k: keyof Draft[string]) => (
    <input
      inputMode="decimal" disabled={!canEdit} value={draft[m]?.[k] ?? ''} aria-label={`${m} ${k}`}
      onChange={(e) => setDraft((d) => ({ ...d, [m]: { ...d[m], [k]: e.target.value } }))}
      className="w-24 px-2 py-1 bg-zinc-100 border border-zinc-200 rounded-lg text-xs text-black font-mono text-right disabled:opacity-60"
    />
  );
  return (
    <div className={card}>
      <h3 className="text-xs font-bold text-black uppercase font-mono">AI price list (USD per 1 million tokens)</h3>
      <p className="text-[11px] text-zinc-600 mt-1 mb-4 leading-relaxed">
        Enter the prices from your Google AI billing page for each model. Audio prices are optional (the text price is used when empty).
        A model without a price shows "Set prices" instead of a guessed cost. Only usage on Claritiy's key is priced.
        {pricing.updatedAt && ` Last changed ${fmtDateTime(pricing.updatedAt)} by ${pricing.updatedBy}.`}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-xs text-zinc-700 min-w-[640px]">
          <thead className="text-[11px] uppercase text-zinc-600 font-mono"><tr><th className="text-left py-1.5">Model</th><th className="text-right">Input</th><th className="text-right">Output</th><th className="text-right">Audio in</th><th className="text-right">Audio out</th></tr></thead>
          <tbody>{Object.keys(draft).sort().map((m) => (
            <tr key={m} className="border-t border-zinc-200/60">
              <td className="py-2 font-mono break-all pr-3">{m}</td>
              <td className="text-right">{field(m, 'inputPerM')}</td>
              <td className="text-right">{field(m, 'outputPerM')}</td>
              <td className="text-right">{field(m, 'audioInputPerM')}</td>
              <td className="text-right">{field(m, 'audioOutputPerM')}</td>
            </tr>
          ))}</tbody>
        </table>
        {Object.keys(draft).length === 0 && <p className="text-xs text-zinc-500 py-3">No model has been used yet. Add one below.</p>}
      </div>
      {canEdit ? (
        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap gap-2">
            <input value={newModel} onChange={(e) => setNewModel(e.target.value)} placeholder="Add a model name" aria-label="New model name"
              className="flex-1 min-w-[12rem] px-3 py-1.5 bg-zinc-100 border border-zinc-200 rounded-xl text-xs text-black" />
            <button
              onClick={() => { const m = newModel.trim(); if (m && !draft[m]) setDraft((d) => ({ ...d, [m]: { inputPerM: '', outputPerM: '', audioInputPerM: '', audioOutputPerM: '' } })); setNewModel(''); }}
              className="px-3 py-1.5 rounded-xl border border-zinc-300 text-xs text-zinc-800 hover:bg-zinc-100">Add model</button>
          </div>
          <div className="flex flex-wrap gap-2">
            <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for the change (required)" aria-label="Reason"
              className="flex-1 min-w-[12rem] px-3 py-1.5 bg-zinc-100 border border-zinc-200 rounded-xl text-xs text-black" />
            <button onClick={save} disabled={busy || reason.trim().length < 3}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-black text-white text-xs font-semibold disabled:opacity-40">
              <Save className="h-3.5 w-3.5" /> {busy ? 'Saving…' : 'Save price list'}
            </button>
          </div>
          {msg && <p className={`text-xs ${msg.ok ? 'text-emerald-600' : 'text-red-600'}`}>{msg.text}</p>}
        </div>
      ) : (
        <p className="mt-4 text-[11px] text-zinc-500">Only staff with the Settings permission can change prices.</p>
      )}
    </div>
  );
};

const Loading = () => (
  <div className="text-center py-10 text-zinc-500 text-xs">
    <div className="h-5 w-5 border-2 border-black/20 border-t-black rounded-full animate-spin mx-auto mb-2" />Loading…
  </div>
);
const ErrorBox: React.FC<{ message: string }> = ({ message }) => (
  <div className="p-4 rounded-xl bg-zinc-100 border border-zinc-300 text-black text-xs flex items-center gap-2">
    <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" /><span className="break-words">{message}</span>
  </div>
);

type Tab = 'overview' | 'accounts' | 'chatbot' | 'pricing';

export const AiUsagePage: React.FC<{ onSelectCustomer?: (id: string) => void; chatbotPanel?: React.ReactNode }> = ({ onSelectCustomer, chatbotPanel }) => {
  const { hasPermission } = useAuth();
  const [days, setDays] = useState(30);
  const [tab, setTab] = useState<Tab>('overview');
  const [account, setAccount] = useState<string | null>(null);
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await adminFetch<{ data: OverviewResponse }>(`/api/v2/admin/ai-usage?days=${days}`);
      if (isOverviewResponse(r.data)) setData(r.data);
      else { setData(null); setError(UNEXPECTED_ANSWER); }
    } catch (e: any) {
      setError(e.message || 'Could not load AI usage');
    } finally {
      setLoading(false);
    }
  }, [days]);
  useEffect(() => { void load(); }, [load]);

  const tabs: Array<{ id: Tab; label: string; icon: React.ElementType }> = [
    { id: 'overview', label: 'Overall', icon: Sparkles },
    { id: 'accounts', label: 'Per account', icon: Users },
    { id: 'chatbot', label: 'Website chatbot', icon: Bot },
    { id: 'pricing', label: 'Price list', icon: Save },
  ];

  return (
    <div className="space-y-5 max-w-full">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-black flex items-center gap-2"><Sparkles className="h-5 w-5" /> AI Usage (Gemini)</h1>
          <p className="text-xs text-zinc-600 mt-1">Tokens as reported by Google, per account and feature. Days are IST. Costs are estimates from your price list; Google's bill is final.</p>
        </div>
        <div className="flex items-center gap-2">
          <select value={days} onChange={(e) => { setDays(Number(e.target.value)); setAccount(null); }} aria-label="Period"
            className="px-3 py-2 bg-zinc-100 border border-zinc-200 rounded-xl text-xs text-zinc-800">
            <option value={1}>Today</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
          </select>
          <button onClick={() => void load()} disabled={loading} className="inline-flex items-center gap-2 px-3.5 py-2 bg-zinc-100 hover:bg-zinc-200 text-zinc-800 border border-zinc-200 rounded-xl text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      <div className="flex gap-1 overflow-x-auto border-b border-zinc-200" role="tablist">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => { setTab(t.id); setAccount(null); }}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs whitespace-nowrap border-b-2 -mb-px ${tab === t.id ? 'border-black text-black' : 'border-transparent text-zinc-600 hover:text-zinc-800'}`}>
            <t.icon className="h-3.5 w-3.5" />{t.label}
          </button>
        ))}
      </div>

      {error && <ErrorBox message={error} />}
      {loading && !data && <Loading />}

      {data && tab === 'overview' && <UsageBody data={data} />}
      {tab === 'accounts' && (account
        ? <AccountDetail id={account} days={days} onBack={() => setAccount(null)} onOpenCustomer={onSelectCustomer} />
        : <AccountsTab days={days} onSelect={setAccount} />)}
      {data && tab === 'chatbot' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Kpi title="Chatbot tokens" value={fmtTokens(data.chatbot.total.totalTokens)} note={`${data.chatbot.total.requests.toLocaleString()} requests`} />
            <Kpi title="Est. chatbot cost" value={data.chatbot.total.unpricedModels.length ? 'Set prices' : fmtUsd(data.chatbot.total.costUsd)} tone={data.chatbot.total.unpricedModels.length ? 'warn' : undefined} note="Website visitors; always on Claritiy's key" />
            <Kpi title="Share of all AI usage" value={data.total.totalTokens ? `${Math.round((data.chatbot.total.totalTokens / data.total.totalTokens) * 100)}%` : '0%'} />
          </div>
          <DailyBars rows={data.chatbot.byDay} title="Chatbot tokens per day" />
          <Breakdown title="Text vs voice" rows={data.chatbot.bySource.map((s) => ({ key: s.source, name: label(s.source), agg: s }))} />
          {chatbotPanel ?? <SiteChatSettingsPanel days={days} />}
        </div>
      )}
      {data && tab === 'pricing' && (
        <PriceListTab pricing={data.pricing} models={data.byModel.map((m) => m.model)} canEdit={hasPermission('settings:manage' as any)} onSaved={() => void load()} />
      )}
    </div>
  );
};
