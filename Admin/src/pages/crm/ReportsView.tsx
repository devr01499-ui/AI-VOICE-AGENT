/**
 * CRM reports: weighted pipeline, forecast, funnel, lead sources, team leaderboard, lost reasons.
 * Values are the expected values staff enter on deals (platform revenue lives in Payments).
 */
import React, { useEffect, useState } from 'react';
import { adminFetch } from '../../lib/api';
import { inr } from '../../lib/format';
import { ErrorNote } from '../../components/Dialog';
import { Avatar, EmptyState, Kpi, Panel } from '../../components/crm/ui';
import { LEAD_SOURCE_LABEL, Reports, STAGE_COLOR, STAGE_LABEL, Stage, shortInr } from '../../lib/crm';
import type { CrmViewProps } from '../CrmPage';
import { AlertTriangle } from 'lucide-react';

const Bar: React.FC<{ value: number; max: number; color?: string; light?: boolean }> = ({ value, max, color = '#09090b', light }) => (
  <div className="h-2 rounded-full bg-zinc-100 overflow-hidden">
    <div className="h-full rounded-full" style={{ width: `${max > 0 ? Math.max(value > 0 ? 2 : 0, (value / max) * 100) : 0}%`, backgroundColor: color, opacity: light ? 0.45 : 1 }} />
  </div>
);
const STEP_LABEL: Record<string, string> = { created: 'Deals added', demo: 'Reached demo', follow_up: 'Reached follow-up', invoice: 'Reached invoice', won: 'Won' };
const monthName = (ym: string) => new Date(`${ym}-01T00:00:00+05:30`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });

export const ReportsView: React.FC<CrmViewProps> = ({ go, version }) => {
  const [days, setDays] = useState(90);
  const [r, setR] = useState<Reports | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setError(null);
    adminFetch<{ data: Reports }>(`/api/v2/admin/crm/reports?days=${days}`).then((res) => setR(res.data)).catch((err) => setError(err?.message || 'Could not load the reports'));
  }, [days, version]);

  if (!r) return <div className="flex-1"><ErrorNote message={error} />{!error && <EmptyState>Loading reports…</EmptyState>}</div>;
  const maxStage = Math.max(...r.pipeline.map((p) => p.valueInr), 1);
  const maxFunnel = Math.max(...r.funnel.map((f) => f.count), 1);
  const maxReason = Math.max(...r.lostReasons.map((x) => x.count), 1);
  const created = r.funnel[0]?.count || 0;

  return (
    <div className="flex flex-col gap-3 flex-1 min-h-0 overflow-y-auto pr-0.5">
      <ErrorNote message={error} />
      <div className="flex flex-wrap items-center gap-2 shrink-0 text-xs">
        <span className="text-zinc-700">Period</span>
        <div className="flex rounded-lg border border-zinc-200 overflow-hidden" role="group" aria-label="Report period">
          {[30, 90, 180, 365].map((d) => (
            <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)} className={`px-3 py-1.5 cursor-pointer ${days === d ? 'bg-black text-white font-semibold' : 'text-zinc-700'}`}>{d === 365 ? '12 months' : `${d} days`}</button>
          ))}
        </div>
        <span className="text-zinc-500">Pipeline and forecast are today’s open deals; won, lost, funnel and sources cover the period.</span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2 shrink-0">
        <Kpi label="Open deals" value={r.totals.openDeals.toLocaleString('en-IN')} sub={`${r.totals.created} added in the period`} />
        <Kpi label="Pipeline value" value={shortInr(r.totals.pipelineValueInr)} sub={inr(r.totals.pipelineValueInr)} />
        <Kpi label="Weighted pipeline" value={shortInr(r.totals.weightedValueInr)} sub="value × stage chance" />
        <Kpi label="Won" value={String(r.totals.won)} sub={inr(r.totals.wonValueInr)} tone={r.totals.won ? 'good' : undefined} />
        <Kpi label="Win rate" value={r.totals.winRate == null ? '—' : `${r.totals.winRate}%`} sub={`${r.totals.won} won · ${r.totals.lost} lost`} />
        <Kpi label="Avg days to win" value={r.totals.avgDaysToWin == null ? '—' : String(r.totals.avgDaysToWin)} sub="added → won" />
      </div>

      {(r.totals.missingCloseDate > 0 || r.totals.missingValue > 0) && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 shrink-0">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>For an accurate forecast: {r.totals.missingValue} open deal{r.totals.missingValue === 1 ? ' has' : 's have'} no expected value and {r.totals.missingCloseDate} no closing date. <button type="button" onClick={() => go('/crm/list')} className="underline cursor-pointer">Open the list</button> and fill them in.</span>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
        <Panel title="Pipeline by stage (today)" className="xl:col-span-2">
          <table className="w-full text-xs">
            <thead className="text-[10px] uppercase font-mono text-zinc-600"><tr><th className="text-left pb-2">Stage</th><th className="text-right pb-2">Deals</th><th className="pb-2 w-[40%]"></th><th className="text-right pb-2">Value</th><th className="text-right pb-2">Chance</th><th className="text-right pb-2">Weighted</th></tr></thead>
            <tbody className="divide-y divide-zinc-100">
              {r.pipeline.map((p) => (
                <tr key={p.stage}>
                  <td className="py-2 pr-2 whitespace-nowrap"><span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ backgroundColor: STAGE_COLOR[p.stage] }} />{STAGE_LABEL[p.stage]}</span></td>
                  <td className="py-2 text-right tabular-nums">{p.count}</td>
                  <td className="py-2 px-3"><Bar value={p.valueInr} max={maxStage} color={STAGE_COLOR[p.stage]} /></td>
                  <td className="py-2 text-right tabular-nums whitespace-nowrap">{inr(p.valueInr)}</td>
                  <td className="py-2 text-right tabular-nums text-zinc-600">{p.probability}%</td>
                  <td className="py-2 text-right tabular-nums whitespace-nowrap font-semibold">{inr(p.weightedInr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>

        <Panel title="Forecast (expected closing date)">
          <div className="space-y-3 text-xs">
            {r.forecast.map((f, i) => (
              <div key={f.month} className="border border-zinc-200 rounded-lg p-3">
                <div className="text-[10px] font-mono uppercase text-zinc-600">{i === 0 ? 'This month' : 'Next month'} · {monthName(f.month)}</div>
                <div className="text-lg font-bold tabular-nums text-black">{inr(f.weightedInr)}</div>
                <div className="text-[11px] text-zinc-600">weighted · {f.count} deal{f.count === 1 ? '' : 's'} worth {inr(f.valueInr)}</div>
              </div>
            ))}
            <p className="text-[11px] text-zinc-500">Only open deals with a closing date count. Weighted = value × the stage’s chance of closing.</p>
          </div>
        </Panel>

        <Panel title={`Funnel: deals added in ${days} days`}>
          {created === 0 ? <EmptyState>No deals added in this period.</EmptyState> : (
            <div className="space-y-2.5 text-xs">
              {r.funnel.map((f) => (
                <div key={f.step}>
                  <div className="flex justify-between mb-1"><span className="text-zinc-800">{STEP_LABEL[f.step] || f.step}</span><span className="tabular-nums">{f.count} <span className="text-zinc-500">({Math.round((f.count / created) * 100)}%)</span></span></div>
                  <Bar value={f.count} max={maxFunnel} color={f.step === 'won' ? STAGE_COLOR.won : f.step === 'created' ? '#09090b' : STAGE_COLOR[f.step as Stage]} />
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel title="Lead sources" bodyClass="p-0 overflow-x-auto">
          {r.bySource.length === 0 ? <EmptyState>No deals added in this period.</EmptyState> : (
            <table className="w-full text-xs">
              <thead className="text-[10px] uppercase font-mono text-zinc-600 bg-zinc-50"><tr><th className="text-left px-4 py-2">Source</th><th className="text-right px-2 py-2">Added</th><th className="text-right px-2 py-2">Won</th><th className="text-right px-2 py-2">Win %</th><th className="text-right px-4 py-2">Won value</th></tr></thead>
              <tbody className="divide-y divide-zinc-100">
                {r.bySource.map((s) => (
                  <tr key={s.source}><td className="px-4 py-2">{LEAD_SOURCE_LABEL[s.source] || s.source}</td><td className="text-right px-2 tabular-nums">{s.created}</td><td className="text-right px-2 tabular-nums">{s.won}</td><td className="text-right px-2 tabular-nums">{s.winRate == null ? '—' : `${s.winRate}%`}</td><td className="text-right px-4 tabular-nums whitespace-nowrap">{inr(s.wonValueInr)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel title="Why deals are lost">
          {r.lostReasons.length === 0 ? <EmptyState>No lost deals in this period.</EmptyState> : (
            <div className="space-y-2.5 text-xs">
              {r.lostReasons.map((x) => (
                <div key={x.reason}>
                  <div className="flex justify-between gap-2 mb-1"><span className="text-zinc-800 first-letter:uppercase break-words">{x.reason}</span><span className="tabular-nums">{x.count}</span></div>
                  <Bar value={x.count} max={maxReason} color="#71717a" />
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel title="Team" className="xl:col-span-3" bodyClass="p-0 overflow-x-auto">
          {r.team.length === 0 ? <EmptyState>No deals have an owner yet.</EmptyState> : (
            <table className="w-full text-xs">
              <thead className="text-[10px] uppercase font-mono text-zinc-600 bg-zinc-50"><tr>{['Person', 'Open deals', 'Open value', 'Won', 'Won value', 'Lost', 'Activities done', 'Overdue now'].map((h, i) => <th key={h} className={`${i ? 'text-right' : 'text-left'} px-4 py-2`}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-zinc-100">
                {r.team.map((t) => (
                  <tr key={t.staffId}>
                    <td className="px-4 py-2"><span className="inline-flex items-center gap-2"><Avatar name={t.name} />{t.name}</span></td>
                    <td className="px-4 py-2 text-right tabular-nums">{t.openDeals}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{inr(t.openValueInr)}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{t.won}</td>
                    <td className="px-4 py-2 text-right tabular-nums font-semibold">{inr(t.wonValueInr)}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{t.lost}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{t.activitiesDone}</td>
                    <td className={`px-4 py-2 text-right tabular-nums ${t.overdue ? 'text-red-700 font-semibold' : ''}`}>{t.overdue}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      </div>
    </div>
  );
};
