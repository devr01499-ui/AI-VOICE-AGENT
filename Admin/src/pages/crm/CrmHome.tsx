/** CRM Home: my numbers, smart suggestions (what to do next) and today's tasks. */
import React, { useCallback, useEffect, useState } from 'react';
import { adminFetch } from '../../lib/api';
import { hasArrays, isRecord, UNEXPECTED_ANSWER } from '../../lib/shape';
import { useAuth } from '../../context/AuthContext';
import { fmtDateTime, inr } from '../../lib/format';
import { ErrorNote } from '../../components/Dialog';
import { EmptyState, Kpi, Panel, StageBadge } from '../../components/crm/ui';
import { ActivityList, FLAG_LABEL, FLAG_SEVERE, Insight, KIND_LABEL, Stats, relTime } from '../../lib/crm';
import type { CrmViewProps } from '../CrmPage';
import { CalendarClock, CalendarPlus, ExternalLink, Lightbulb, Phone } from 'lucide-react';

export const CrmHome: React.FC<CrmViewProps & { stats: Stats | null }> = ({ stats, openDeal, go, schedule, notify, version }) => {
  const { staff } = useAuth();
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [tips, setTips] = useState<{ items: Insight[]; counts: Record<string, number> } | null>(null);
  const [today, setToday] = useState<ActivityList | null>(null);
  const [overdue, setOverdue] = useState<ActivityList | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const [t, a, o] = await Promise.all([
        adminFetch<{ data: { items: Insight[]; counts: Record<string, number> } }>(`/api/v2/admin/crm/insights?scope=${scope}`),
        adminFetch<{ data: ActivityList }>('/api/v2/admin/crm/activities?when=today&scope=mine&pageSize=50'),
        adminFetch<{ data: ActivityList }>('/api/v2/admin/crm/activities?when=overdue&scope=mine&pageSize=50'),
      ]);
      // Render only complete answers; anything else is an error note, not a crash (tester audit 2026-12-02).
      if (!hasArrays(t.data, 'items') || !isRecord(t.data.counts) || !hasArrays(a.data, 'rows') || !hasArrays(o.data, 'rows')) {
        setError(UNEXPECTED_ANSWER);
        return;
      }
      setTips(t.data);
      setToday(a.data);
      setOverdue(o.data);
    } catch (err: any) {
      setError(err?.message || 'Could not load your CRM home');
    }
  }, [scope]);
  useEffect(() => { load(); }, [load, version]);
  useEffect(() => {
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  const done = async (id: string) => {
    try {
      await adminFetch(`/api/v2/admin/crm/appointments/${id}/done`, { method: 'POST', body: JSON.stringify({ done: true }) });
      notify('Task marked done.');
    } catch (err: any) {
      setError(err?.message || 'Could not update the task');
    }
  };

  const hour = Number(new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }));
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const tasks = [...(overdue?.rows || []), ...(today?.rows || [])];
  const highCount = (tips?.items || []).filter((i) => i.severity === 'high').length;

  return (
    <div className="flex flex-col gap-3 min-h-0 flex-1">
      <ErrorNote message={error} />
      <div className="flex flex-wrap items-end justify-between gap-2 shrink-0">
        <div>
          <h1 className="text-lg font-bold text-black">{greeting}{staff?.name ? `, ${staff.name.split(' ')[0]}` : ''}</h1>
          <p className="text-xs text-zinc-600">{new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long' })} · {highCount ? `${highCount} ${highCount === 1 ? 'thing needs' : 'things need'} you first` : 'nothing urgent'} · times in IST</p>
        </div>
      </div>

      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2 shrink-0" aria-label="My sales numbers">
          <Kpi label="My overdue tasks" value={String(stats.myAppointmentsOverdue)} sub="do these first" tone={stats.myAppointmentsOverdue ? 'warn' : undefined} onClick={() => go('/crm/activities')} />
          <Kpi label="My tasks today" value={String(stats.myAppointmentsToday)} sub="calls, demos, follow-ups" onClick={() => go('/crm/activities')} />
          <Kpi label="Open deals" value={stats.openDeals.toLocaleString('en-IN')} sub={`${stats.byStage.demo} demo · ${stats.byStage.follow_up} follow-up · ${stats.byStage.invoice} invoice`} onClick={() => go('/crm/pipeline')} />
          <Kpi label="New sign-ups, 7 days" value={stats.signupsLast7Days.toLocaleString('en-IN')} sub={`${stats.byStage.signup} waiting on the board`} />
          <Kpi label="Won this month" value={String(stats.wonThisMonth)} sub={stats.wonValueThisMonthInr ? `${inr(stats.wonValueThisMonthInr)} expected value` : 'IST calendar month'} tone={stats.wonThisMonth ? 'good' : undefined} />
          <Kpi label="Renewals due" value={String(stats.renewalsDue)} sub={`win rate 90 d: ${stats.winRate90Days == null ? '—' : `${stats.winRate90Days}%`}`} onClick={() => go('/crm/pipeline')} />
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_380px] gap-3 flex-1 min-h-0">
        <Panel
          title="Smart suggestions"
          icon={<Lightbulb className="h-3.5 w-3.5" />}
          className="min-h-[320px] xl:min-h-0"
          bodyClass="overflow-y-auto flex-1"
          actions={
            <div className="flex rounded-lg border border-zinc-200 overflow-hidden text-[11px]" role="group" aria-label="Whose suggestions">
              {(['mine', 'all'] as const).map((s) => (
                <button key={s} type="button" aria-pressed={scope === s} onClick={() => setScope(s)} className={`px-2.5 py-1 cursor-pointer ${scope === s ? 'bg-black text-white font-semibold' : 'text-zinc-700'}`}>{s === 'mine' ? 'Mine' : 'Whole team'}</button>
              ))}
            </div>
          }
        >
          {tips && Object.keys(tips.counts).length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-4 pt-3">
              {Object.entries(tips.counts).sort((a, b) => b[1] - a[1]).map(([k, n]) => (
                <span key={k} className={`text-[10px] px-2 py-0.5 rounded-full border ${FLAG_SEVERE.has(k) ? 'border-red-200 bg-red-50 text-red-700' : 'border-zinc-200 bg-zinc-50 text-zinc-700'}`}>{FLAG_LABEL[k] || k}: {n}</span>
              ))}
            </div>
          )}
          {!tips ? <EmptyState>Loading suggestions…</EmptyState> : tips.items.length === 0 ? (
            <EmptyState>All caught up: every open deal has a next step and recent activity.</EmptyState>
          ) : (
            <ul className="divide-y divide-zinc-100">
              {tips.items.map((t) => (
                <li key={t.dealId} className="flex items-start gap-3 px-4 py-2.5 hover:bg-zinc-50">
                  <span className={`mt-1 h-8 w-1 rounded-full shrink-0 ${t.severity === 'high' ? 'bg-red-500' : 'bg-amber-400'}`} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <button type="button" onClick={() => openDeal(t.dealId)} className="text-xs font-semibold text-black hover:underline cursor-pointer text-left">{t.title}</button>
                      <StageBadge stage={t.stage} />
                      {scope === 'all' && <span className="text-[10px] text-zinc-500">{t.ownerName || 'No owner'}</span>}
                    </div>
                    <p className="text-[11px] text-zinc-800">{t.message} <span className="text-zinc-500">{t.suggestion}</span></p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {t.phone && <a href={`tel:${t.phone}`} title={`Call ${t.phone}`} aria-label={`Call ${t.title}`} className="p-1.5 rounded-lg border border-zinc-200 text-zinc-700 hover:border-zinc-400"><Phone className="h-3.5 w-3.5" /></a>}
                    <button type="button" onClick={() => schedule({ dealId: t.dealId, title: t.title, kind: t.type === 'renewal_due' ? 'renewal' : 'follow_up' })} title="Schedule a task" aria-label={`Schedule a task for ${t.title}`} className="p-1.5 rounded-lg border border-zinc-200 text-zinc-700 hover:border-zinc-400 cursor-pointer"><CalendarPlus className="h-3.5 w-3.5" /></button>
                    <button type="button" onClick={() => openDeal(t.dealId)} title="Open the deal" aria-label={`Open ${t.title}`} className="p-1.5 rounded-lg border border-zinc-200 text-zinc-700 hover:border-zinc-400 cursor-pointer"><ExternalLink className="h-3.5 w-3.5" /></button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="My tasks: overdue & today" icon={<CalendarClock className="h-3.5 w-3.5" />} className="min-h-[260px] xl:min-h-0" bodyClass="overflow-y-auto flex-1"
          actions={<button type="button" onClick={() => go('/crm/activities')} className="text-[11px] underline text-zinc-700 cursor-pointer">All activities</button>}>
          {tasks.length === 0 ? <EmptyState>Nothing due today. Plan tomorrow from the suggestions.</EmptyState> : (
            <ul className="divide-y divide-zinc-100">
              {tasks.map((a) => {
                const late = new Date(a.dueAt).getTime() < Date.now();
                return (
                  <li key={a.id} className="flex items-start justify-between gap-2 px-4 py-2.5">
                    <button type="button" onClick={() => openDeal(a.dealId)} className="text-left min-w-0 cursor-pointer group">
                      <span className={`block text-xs font-semibold ${late ? 'text-red-700' : 'text-black'} group-hover:underline truncate`}>{KIND_LABEL[a.kind] || a.kind} · {a.deal?.title}</span>
                      <span className="block text-[11px] text-zinc-600">{late ? `Overdue ${relTime(a.dueAt)} · ` : ''}{fmtDateTime(a.dueAt)}{a.deal?.phone ? ` · ${a.deal.phone}` : ''}</span>
                      {a.note && <span className="block text-[11px] text-zinc-500 truncate">{a.note}</span>}
                    </button>
                    <button type="button" onClick={() => done(a.id)} className="text-[11px] px-2 py-1 rounded-lg border border-zinc-200 text-zinc-700 hover:border-zinc-400 cursor-pointer shrink-0">Done</button>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
};
