/**
 * Deals list (Zoho "list view"): quick filters and field filters on the left, a sortable table
 * that fills the rest, select rows to assign an owner in bulk, pages of 50/100/200.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { adminFetch } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { fmtDate, inr } from '../../lib/format';
import { ErrorNote, fieldClass, primaryBtn } from '../../components/Dialog';
import { Avatar, EmptyState, FlagChips, RatingDot, StageBadge } from '../../components/crm/ui';
import { DealList, KIND_LABEL, LEAD_SOURCES, LEAD_SOURCE_LABEL, RATINGS, RATING_LABEL, STAGES, STAGE_LABEL, Stage, relTime } from '../../lib/crm';
import type { CrmViewProps } from '../CrmPage';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Filter } from 'lucide-react';

export interface ListPreset { q?: string; stage?: Stage; filter?: string }

const QUICK = [
  { key: 'open', label: 'All open deals', filter: 'open' },
  { key: 'mine', label: 'My open deals', filter: 'open', owner: 'me' },
  { key: 'overdue', label: 'Overdue tasks', filter: 'overdue' },
  { key: 'no_next_step', label: 'No next step', filter: 'no_next_step' },
  { key: 'untouched', label: 'Untouched 7+ days', filter: 'untouched' },
  { key: 'closing_month', label: 'Closing this month', filter: 'closing_month' },
  { key: 'hot', label: 'Hot deals', filter: 'hot' },
  { key: 'new_7d', label: 'Added this week', filter: 'new_7d' },
  { key: 'unassigned', label: 'No owner', filter: 'open', owner: 'none' },
  { key: 'all', label: 'Everything (incl. closed)', filter: '' },
] as const;

const COLS: Array<{ key: string; label: string; sort?: string; className?: string }> = [
  { key: 'title', label: 'Deal', sort: 'name', className: 'min-w-[180px]' },
  { key: 'stage', label: 'Stage', sort: 'stage' },
  { key: 'value', label: 'Value', sort: 'value', className: 'text-right' },
  { key: 'close', label: 'Closing', sort: 'close' },
  { key: 'owner', label: 'Owner' },
  { key: 'source', label: 'Source', className: 'hidden 2xl:table-cell' },
  { key: 'activity', label: 'Last activity', sort: 'activity' },
  { key: 'next', label: 'Next task' },
  { key: 'flags', label: 'Attention' },
];

export const ListView: React.FC<CrmViewProps & { preset: ListPreset }> = ({ preset, staffList, openDeal, notify, version }) => {
  const { hasPermission } = useAuth();
  const canEdit = hasPermission('crm:edit');
  const [quick, setQuick] = useState<string>(preset.stage || preset.q ? 'all' : 'open');
  const [q, setQ] = useState(preset.q || '');
  const [stages, setStages] = useState<Stage[]>(preset.stage ? [preset.stage] : []);
  const [owner, setOwner] = useState('');
  const [source, setSource] = useState('');
  const [rating, setRating] = useState('');
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' }>({ key: 'updated', dir: 'desc' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [data, setData] = useState<DealList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkOwner, setBulkOwner] = useState('');
  const [busy, setBusy] = useState(false);
  const [showFilters, setShowFilters] = useState(true);

  // A new search or stage from the top bar / pipeline replaces the filters.
  useEffect(() => {
    setQ(preset.q || '');
    setStages(preset.stage ? [preset.stage] : []);
    setQuick(preset.stage || preset.q ? 'all' : 'open');
    setPage(1);
  }, [preset]);

  const load = useCallback(async () => {
    const qp = QUICK.find((x) => x.key === quick) || QUICK[0];
    const qs = new URLSearchParams();
    if (q) qs.set('q', q);
    if (qp.filter) qs.set('filter', qp.filter);
    const ownerParam = owner || ('owner' in qp ? qp.owner : '');
    if (ownerParam) qs.set('owner', ownerParam);
    if (stages.length) qs.set('stage', stages.join(','));
    if (source) qs.set('leadSource', source);
    if (rating) qs.set('rating', rating);
    qs.set('sort', sort.key);
    qs.set('dir', sort.dir);
    qs.set('page', String(page));
    qs.set('pageSize', String(pageSize));
    try {
      setError(null);
      const res = await adminFetch<{ data: DealList }>(`/api/v2/admin/crm/deals?${qs.toString()}`);
      setData(res.data);
    } catch (err: any) {
      setError(err?.message || 'Could not load the list');
    }
  }, [quick, q, owner, stages, source, rating, sort, page, pageSize]);
  useEffect(() => { load(); }, [load, version]);
  useEffect(() => { setSelected(new Set()); }, [quick, q, owner, stages, source, rating, page, pageSize]);

  const toggleSort = (key?: string) => {
    if (!key) return;
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'name' || key === 'close' ? 'asc' : 'desc' }));
    setPage(1);
  };
  const rows = data?.rows || [];
  const allChecked = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  const assign = async () => {
    try {
      setBusy(true);
      const res = await adminFetch<{ data: { updated: number; unchanged: number } }>('/api/v2/admin/crm/deals/bulk-assign', { method: 'POST', body: JSON.stringify({ ids: [...selected], ownerStaffId: bulkOwner === 'none' ? null : bulkOwner }) });
      setSelected(new Set());
      notify(`${res.data.updated} deal${res.data.updated === 1 ? '' : 's'} assigned${res.data.unchanged ? ` (${res.data.unchanged} already had that owner)` : ''}.`);
    } catch (err: any) {
      setError(err?.message || 'Could not assign');
    } finally {
      setBusy(false);
    }
  };
  const reset = () => { setQuick('open'); setQ(''); setStages([]); setOwner(''); setSource(''); setRating(''); setPage(1); };

  return (
    <div className="flex flex-col md:flex-row gap-3 flex-1 min-h-0">
      {/* Filters */}
      <aside aria-label="Filters" className={`${showFilters ? '' : 'hidden'} md:w-56 shrink-0 bg-white border border-zinc-200 rounded-xl overflow-y-auto text-xs`}>
        <div className="px-3 py-2.5 border-b border-zinc-200 flex items-center justify-between">
          <span className="font-mono uppercase text-[11px] text-zinc-700 font-semibold">Filter deals</span>
          <button type="button" onClick={reset} className="text-[11px] underline text-zinc-600 cursor-pointer">Reset</button>
        </div>
        <div className="p-2 space-y-0.5" role="radiogroup" aria-label="Quick filters">
          {QUICK.map((x) => (
            <button key={x.key} type="button" role="radio" aria-checked={quick === x.key} onClick={() => { setQuick(x.key); setPage(1); }}
              className={`w-full text-left px-2.5 py-1.5 rounded-lg cursor-pointer ${quick === x.key ? 'bg-black text-white font-semibold' : 'text-zinc-700 hover:bg-zinc-100'}`}>{x.label}</button>
          ))}
        </div>
        <div className="p-3 border-t border-zinc-200 space-y-3">
          <label className="block"><span className="block text-[11px] text-zinc-600 mb-1">Search</span>
            <input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Name, email, phone" className={fieldClass} />
          </label>
          <fieldset>
            <legend className="text-[11px] text-zinc-600 mb-1">Stage</legend>
            <div className="grid grid-cols-1 gap-0.5">
              {STAGES.map((s) => (
                <label key={s} className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={stages.includes(s)} onChange={(e) => { setStages(e.target.checked ? [...stages, s] : stages.filter((x) => x !== s)); setPage(1); }} className="accent-black" />
                  {STAGE_LABEL[s]}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="block"><span className="block text-[11px] text-zinc-600 mb-1">Owner</span>
            <select value={owner} onChange={(e) => { setOwner(e.target.value); setPage(1); }} className={fieldClass}>
              <option value="">Any</option>
              <option value="me">Me</option>
              <option value="none">No owner</option>
              {staffList.map((s) => <option key={s.id} value={s.id}>{s.name || s.email}</option>)}
            </select>
          </label>
          <label className="block"><span className="block text-[11px] text-zinc-600 mb-1">Lead source</span>
            <select value={source} onChange={(e) => { setSource(e.target.value); setPage(1); }} className={fieldClass}>
              <option value="">Any</option>
              {LEAD_SOURCES.map((s) => <option key={s} value={s}>{LEAD_SOURCE_LABEL[s]}</option>)}
            </select>
          </label>
          <label className="block"><span className="block text-[11px] text-zinc-600 mb-1">Rating</span>
            <select value={rating} onChange={(e) => { setRating(e.target.value); setPage(1); }} className={fieldClass}>
              <option value="">Any</option>
              {RATINGS.map((r) => <option key={r} value={r}>{RATING_LABEL[r]}</option>)}
            </select>
          </label>
        </div>
      </aside>

      {/* Table */}
      <section aria-label="Deals" className="flex-1 min-w-0 min-h-0 bg-white border border-zinc-200 rounded-xl flex flex-col">
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-zinc-200 text-xs shrink-0">
          <button type="button" onClick={() => setShowFilters((v) => !v)} className="md:hidden p-1.5 rounded-lg border border-zinc-200 cursor-pointer" aria-label="Show filters"><Filter className="h-3.5 w-3.5" /></button>
          <span className="text-zinc-700"><strong className="text-black">{data?.total ?? '…'}</strong> deals · value <strong className="text-black">{inr(data?.totalValueInr || 0)}</strong></span>
          {canEdit && selected.size > 0 && (
            <div className="flex items-center gap-2 bg-zinc-100 border border-zinc-200 rounded-lg px-2 py-1">
              <span>{selected.size} selected · assign to</span>
              <select aria-label="Assign selected to" value={bulkOwner} onChange={(e) => setBulkOwner(e.target.value)} className="px-2 py-1 border border-zinc-200 rounded-lg bg-white text-xs">
                <option value="">Choose…</option>
                <option value="none">Nobody</option>
                {staffList.map((s) => <option key={s.id} value={s.id}>{s.name || s.email}</option>)}
              </select>
              <button type="button" onClick={assign} disabled={busy || !bulkOwner} className={`${primaryBtn} !px-3 !py-1`}>Assign</button>
            </div>
          )}
          <div className="ml-auto flex items-center gap-2">
            <label className="flex items-center gap-1 text-zinc-600">Rows
              <select aria-label="Rows per page" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }} className="px-1.5 py-1 border border-zinc-200 rounded-lg bg-white text-xs">
                {[50, 100, 200].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="p-1 rounded-lg border border-zinc-200 disabled:opacity-40 cursor-pointer"><ChevronLeft className="h-3.5 w-3.5" /></button>
            <span className="tabular-nums">{page}/{pages}</span>
            <button type="button" aria-label="Next page" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} className="p-1 rounded-lg border border-zinc-200 disabled:opacity-40 cursor-pointer"><ChevronRight className="h-3.5 w-3.5" /></button>
          </div>
        </div>
        <ErrorNote message={error} />
        <div className="flex-1 min-h-0 overflow-auto">
          {data && rows.length === 0 ? <EmptyState>No deals match these filters.</EmptyState> : (
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-zinc-50 z-10 text-[10px] uppercase font-mono text-zinc-600">
                <tr className="border-b border-zinc-200">
                  {canEdit && <th className="w-8 px-3 py-2"><input type="checkbox" aria-label="Select all on this page" checked={allChecked} onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} className="accent-black" /></th>}
                  {COLS.map((c) => (
                    <th key={c.key} className={`px-3 py-2 text-left font-semibold whitespace-nowrap ${c.className || ''}`}>
                      {c.sort ? (
                        <button type="button" onClick={() => toggleSort(c.sort)} className="inline-flex items-center gap-1 uppercase cursor-pointer hover:text-black">
                          {c.label}{sort.key === c.sort && (sort.dir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                        </button>
                      ) : c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {rows.map((r) => {
                  const next = r.nextAppointment;
                  const late = next ? new Date(next.dueAt).getTime() < Date.now() : false;
                  return (
                    <tr key={r.id} className={`hover:bg-zinc-50 ${selected.has(r.id) ? 'bg-zinc-50' : ''}`}>
                      {canEdit && <td className="px-3 py-2"><input type="checkbox" aria-label={`Select ${r.title}`} checked={selected.has(r.id)} onChange={(e) => { const s = new Set(selected); if (e.target.checked) s.add(r.id); else s.delete(r.id); setSelected(s); }} className="accent-black" /></td>}
                      <td className="px-3 py-2 min-w-[200px]">
                        <span className="inline-flex items-center gap-1.5"><button type="button" onClick={() => openDeal(r.id)} className="font-semibold text-black hover:underline cursor-pointer text-left">{r.title}</button><RatingDot rating={r.rating} /></span>
                        <div className="text-[11px] text-zinc-500 truncate max-w-[260px]">{[r.contactName, r.company !== r.title ? r.company : null, r.phone].filter(Boolean).join(' · ')}</div>
                      </td>
                      <td className="px-3 py-2"><StageBadge stage={r.stage} /></td>
                      <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{r.valueInr != null ? inr(r.valueInr) : <span className="text-zinc-400">—</span>}</td>
                      <td className={`px-3 py-2 whitespace-nowrap ${r.flags.includes('close_passed') ? 'text-red-700' : 'text-zinc-700'}`}>{r.expectedCloseAt ? fmtDate(r.expectedCloseAt) : <span className="text-zinc-400">—</span>}</td>
                      <td className="px-3 py-2 whitespace-nowrap"><span className="inline-flex items-center gap-1.5"><Avatar name={r.ownerName} />{r.ownerName || <span className="text-zinc-400">none</span>}</span></td>
                      <td className="px-3 py-2 whitespace-nowrap text-zinc-700 hidden 2xl:table-cell">{r.leadSource ? LEAD_SOURCE_LABEL[r.leadSource] : r.source === 'signup' ? 'Self sign-up' : <span className="text-zinc-400">—</span>}</td>
                      <td className="px-3 py-2 whitespace-nowrap text-zinc-700">{r.lastActivityAt ? relTime(r.lastActivityAt) : <span className="text-zinc-400">never</span>}</td>
                      <td className={`px-3 py-2 whitespace-nowrap ${late ? 'text-red-700 font-semibold' : 'text-zinc-700'}`}>{next ? `${KIND_LABEL[next.kind] || next.kind} ${relTime(next.dueAt)}` : <span className="text-zinc-400">—</span>}</td>
                      <td className="px-3 py-2"><div className="flex flex-wrap gap-1"><FlagChips flags={r.flags} max={2} /></div></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
};
