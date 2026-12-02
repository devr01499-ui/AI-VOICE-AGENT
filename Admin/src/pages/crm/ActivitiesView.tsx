/** Activities: every call, demo and follow-up with a time; done, snooze or open the deal in one click. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { adminFetch } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { fmtDateTime } from '../../lib/format';
import { ErrorNote } from '../../components/Dialog';
import { Avatar, EmptyState, StageBadge } from '../../components/crm/ui';
import { ActivityList, KIND_LABEL, quickTimes, relTime } from '../../lib/crm';
import type { CrmViewProps } from '../CrmPage';
import { ChevronLeft, ChevronRight } from 'lucide-react';

const WHEN = [
  { key: 'overdue', label: 'Overdue' },
  { key: 'today', label: 'Today' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'done', label: 'Done (30 days)' },
] as const;

export const ActivitiesView: React.FC<CrmViewProps> = ({ openDeal, notify, version }) => {
  const { staff, hasPermission } = useAuth();
  const canEdit = hasPermission('crm:edit');
  const [when, setWhen] = useState<string>('today');
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ActivityList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [snoozing, setSnoozing] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const res = await adminFetch<{ data: ActivityList }>(`/api/v2/admin/crm/activities?when=${when}&scope=${scope}&page=${page}&pageSize=100`);
      setData(res.data);
    } catch (err: any) {
      setError(err?.message || 'Could not load the activities');
    }
  }, [when, scope, page]);
  useEffect(() => { load(); }, [load, version]);
  // Opened with nothing left today but something overdue: show Overdue (once, never against a click).
  const autoSwitched = useRef(false);
  useEffect(() => {
    if (autoSwitched.current || !data) return;
    autoSwitched.current = true;
    if (when === 'today' && data.total === 0 && data.counts.overdue > 0) setWhen('overdue');
  }, [data, when]);

  const mayChange = (staffId: string) => staffId === staff?.id || staff?.role === 'owner' || staff?.role === 'admin';
  const done = async (id: string, isDone: boolean) => {
    try {
      await adminFetch(`/api/v2/admin/crm/appointments/${id}/done`, { method: 'POST', body: JSON.stringify({ done: isDone }) });
      notify(isDone ? 'Task marked done.' : 'Task reopened.');
    } catch (err: any) {
      setError(err?.message || 'Could not update the task');
    }
  };
  const snooze = async (id: string, local: string) => {
    try {
      setSnoozing(null);
      await adminFetch(`/api/v2/admin/crm/appointments/${id}`, { method: 'PATCH', body: JSON.stringify({ dueAt: new Date(local).toISOString() }) });
      notify('Task moved. A new reminder email goes 30 minutes before.');
    } catch (err: any) {
      setError(err?.message || 'Could not move the task');
    }
  };

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <section aria-label="Activities" className="flex-1 min-h-0 bg-white border border-zinc-200 rounded-xl flex flex-col">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-zinc-200 text-xs shrink-0">
        <div className="flex gap-1" role="tablist" aria-label="When">
          {WHEN.map((w) => {
            const n = w.key === 'done' ? null : data?.counts[w.key as 'overdue' | 'today' | 'upcoming'];
            return (
              <button key={w.key} type="button" role="tab" aria-selected={when === w.key} onClick={() => { setWhen(w.key); setPage(1); }}
                className={`px-3 py-1.5 rounded-lg cursor-pointer ${when === w.key ? 'bg-black text-white font-semibold' : 'text-zinc-700 hover:bg-zinc-100'}`}>
                {w.label}{n != null ? <span className={`ml-1.5 tabular-nums ${w.key === 'overdue' && n > 0 && when !== w.key ? 'text-red-700 font-bold' : ''}`}>{n}</span> : null}
              </button>
            );
          })}
        </div>
        <div className="flex rounded-lg border border-zinc-200 overflow-hidden ml-auto" role="group" aria-label="Whose tasks">
          {(['mine', 'all'] as const).map((s) => (
            <button key={s} type="button" aria-pressed={scope === s} onClick={() => { setScope(s); setPage(1); }} className={`px-3 py-1.5 cursor-pointer ${scope === s ? 'bg-black text-white font-semibold' : 'text-zinc-700'}`}>{s === 'mine' ? 'My tasks' : 'Whole team'}</button>
          ))}
        </div>
        <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="p-1 rounded-lg border border-zinc-200 disabled:opacity-40 cursor-pointer"><ChevronLeft className="h-3.5 w-3.5" /></button>
        <span className="tabular-nums">{page}/{pages}</span>
        <button type="button" aria-label="Next page" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} className="p-1 rounded-lg border border-zinc-200 disabled:opacity-40 cursor-pointer"><ChevronRight className="h-3.5 w-3.5" /></button>
      </div>
      <ErrorNote message={error} />
      <div className="flex-1 min-h-0 overflow-auto">
        {data && data.rows.length === 0 ? (
          <EmptyState>{when === 'overdue' ? 'Nothing overdue. Well done.' : when === 'today' ? 'Nothing left for today.' : when === 'upcoming' ? 'Nothing planned yet: schedule next steps from Home or a deal.' : 'Nothing done in the last 30 days.'}</EmptyState>
        ) : (
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-zinc-50 text-[10px] uppercase font-mono text-zinc-600 z-10">
              <tr className="border-b border-zinc-200">
                {['Task', 'Deal', 'Stage', 'When', 'Assigned to', 'Note', ''].map((h) => <th key={h} className="px-3 py-2 text-left font-semibold whitespace-nowrap">{h}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {(data?.rows || []).map((a) => {
                const late = !a.doneAt && new Date(a.dueAt).getTime() < Date.now();
                return (
                  <tr key={a.id} className="hover:bg-zinc-50 align-top">
                    <td className={`px-3 py-2 font-semibold whitespace-nowrap ${late ? 'text-red-700' : 'text-black'}`}>{KIND_LABEL[a.kind] || a.kind}</td>
                    <td className="px-3 py-2 min-w-[180px]">
                      <button type="button" onClick={() => openDeal(a.dealId)} className="font-semibold text-black hover:underline cursor-pointer text-left">{a.deal?.title}</button>
                      <div className="text-[11px] text-zinc-500">{[a.deal?.contactName, a.deal?.phone].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="px-3 py-2">{a.deal && <StageBadge stage={a.deal.stage} />}</td>
                    <td className={`px-3 py-2 whitespace-nowrap ${late ? 'text-red-700' : 'text-zinc-700'}`}>{fmtDateTime(a.doneAt || a.dueAt)}<div className="text-[10px]">{a.doneAt ? 'done' : relTime(a.dueAt)}</div></td>
                    <td className="px-3 py-2 whitespace-nowrap"><span className="inline-flex items-center gap-1.5"><Avatar name={a.staffName} />{a.staffName || 'staff'}</span></td>
                    <td className="px-3 py-2 text-zinc-700 max-w-[320px] break-words">{a.note || <span className="text-zinc-400">—</span>}</td>
                    <td className="px-3 py-2 whitespace-nowrap text-right">
                      {a.deal?.phone && !a.doneAt && <a href={`tel:${a.deal.phone}`} className="mr-2 underline text-zinc-700">Call</a>}
                      {canEdit && mayChange(a.staffId) && (a.doneAt ? (
                        <button type="button" onClick={() => done(a.id, false)} className="underline text-zinc-600 cursor-pointer">Reopen</button>
                      ) : (
                        <span className="relative inline-flex gap-1">
                          <button type="button" onClick={() => done(a.id, true)} className="px-2 py-1 rounded-lg bg-black text-white font-semibold cursor-pointer">Done</button>
                          <button type="button" onClick={() => setSnoozing(snoozing === a.id ? null : a.id)} aria-expanded={snoozing === a.id} className="px-2 py-1 rounded-lg border border-zinc-200 text-zinc-700 cursor-pointer">Snooze</button>
                          {snoozing === a.id && (
                            <span className="absolute right-0 top-8 z-20 bg-white border border-zinc-200 rounded-lg shadow-lg p-1 flex flex-col min-w-[140px]">
                              {quickTimes().map((qt) => <button key={qt.label} type="button" onClick={() => snooze(a.id, qt.value)} className="text-left px-2 py-1.5 rounded hover:bg-zinc-100 cursor-pointer">{qt.label}</button>)}
                            </span>
                          )}
                        </span>
                      ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
};
