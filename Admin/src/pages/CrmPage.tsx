/**
 * Sales CRM workspace (owner request 2026-12-02: "like Zoho CRM, easy to use, reminders, smart,
 * accurate data, use the whole screen"). Module tabs across the top; each view fills the space.
 * Paths: /crm (Home), /crm/pipeline, /crm/list, /crm/activities, /crm/reports, /crm/approvals,
 * /crm/deals/<id> (full-page record).
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { adminFetch } from '../lib/api';
import { hasNumbers, isRecord, UNEXPECTED_ANSWER } from '../lib/shape';
import { useAuth } from '../context/AuthContext';
import { ErrorNote, SuccessNote, primaryBtn } from '../components/Dialog';
import { NewDealDialog, ScheduleDialog } from '../components/crm/dialogs';
import { CrmHome } from './crm/CrmHome';
import { PipelineView } from './crm/PipelineView';
import { ListView, ListPreset } from './crm/ListView';
import { ActivitiesView } from './crm/ActivitiesView';
import { ReportsView } from './crm/ReportsView';
import { ApprovalsView } from './crm/ApprovalsView';
import { DealRecord } from './crm/DealRecord';
import { CrmStaff, Stats } from '../lib/crm';
import { BarChart3, CalendarCheck2, Home, List, Plus, ReceiptText, Search, SquareKanban } from 'lucide-react';

export interface CrmViewProps {
  staffList: CrmStaff[];
  openDeal: (id: string) => void;
  go: (path: string) => void;
  notify: (msg: string) => void;
  schedule: (target: { dealId: string; title: string; kind?: string }) => void;
  /** Changes whenever something was saved anywhere in the CRM, so views reload. */
  version: number;
  bump: () => void;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const CrmPage: React.FC<{ path: string; onNavigate: (path: string) => void; onSelectCustomer?: (id: string) => void }> = ({ path, onNavigate, onSelectCustomer }) => {
  const { hasPermission } = useAuth();
  const canEdit = hasPermission('crm:edit');
  const canApprove = hasPermission('crm:invoice_approve');
  const [staffList, setStaffList] = useState<CrmStaff[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [adding, setAdding] = useState(false);
  const [scheduleTarget, setScheduleTarget] = useState<{ dealId: string; title: string; kind?: string } | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [listPreset, setListPreset] = useState<ListPreset>({});

  const seg = path.replace(/^\/crm\/?/, '').split('/');
  const view = seg[0] === 'deals' && UUID_RE.test(seg[1] || '') ? 'record' : seg[0] || 'home';
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    adminFetch<{ data: CrmStaff[] }>('/api/v2/admin/crm/staff').then((r) => setStaffList(r.data)).catch(() => {});
  }, []);
  useEffect(() => {
    adminFetch<{ data: Stats }>('/api/v2/admin/crm/stats').then((r) => (hasNumbers(r.data, 'openDeals', 'signupsLast7Days', 'wonThisMonth', 'renewalsDue', 'myAppointmentsToday', 'myAppointmentsOverdue') && isRecord(r.data.byStage) ? setStats(r.data) : setError(UNEXPECTED_ANSWER))).catch((err) => setError(err?.message || 'Could not load the CRM'));
  }, [version]);
  // Notices fade after a while so they never pile up.
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  const go = useCallback((p: string) => { setError(null); onNavigate(p); }, [onNavigate]);
  const openDeal = useCallback((id: string) => go(`/crm/deals/${id}`), [go]);
  const common: CrmViewProps = useMemo(() => ({
    staffList, openDeal, go, version, bump,
    notify: (m: string) => { setNotice(m); bump(); },
    schedule: (t) => setScheduleTarget(t),
  }), [staffList, openDeal, go, version, bump]);

  const tasksDue = (stats?.myAppointmentsOverdue || 0) + (stats?.myAppointmentsToday || 0);
  const tabs = [
    { key: 'home', label: 'Home', icon: Home, path: '/crm' },
    { key: 'pipeline', label: 'Pipeline', icon: SquareKanban, path: '/crm/pipeline' },
    { key: 'list', label: 'Deals list', icon: List, path: '/crm/list' },
    { key: 'activities', label: 'Activities', icon: CalendarCheck2, path: '/crm/activities', badge: tasksDue, warn: (stats?.myAppointmentsOverdue || 0) > 0 },
    { key: 'reports', label: 'Reports', icon: BarChart3, path: '/crm/reports' },
    { key: 'approvals', label: canApprove ? 'Approvals' : 'Invoices', icon: ReceiptText, path: '/crm/approvals', badge: canApprove ? stats?.invoiceRequestsPending || 0 : 0 },
  ];

  const search = (e: React.FormEvent) => {
    e.preventDefault();
    setListPreset({ q: searchInput.trim(), filter: '' });
    go('/crm/list');
  };

  return (
    <div className="flex flex-col gap-3 min-w-0 md:h-[calc(100vh-3.5rem-2rem)] md:min-h-[560px]">
      {/* Module bar */}
      <div className="flex flex-col lg:flex-row lg:items-center gap-2 shrink-0">
        <nav aria-label="CRM modules" className="flex items-center gap-1 overflow-x-auto bg-zinc-100 border border-zinc-200 rounded-xl p-1 min-w-0">
          {tabs.map((t) => {
            const active = view === t.key;
            const Icon = t.icon;
            return (
              <button
                key={t.key}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => { if (t.key === 'list') setListPreset({}); go(t.path); }}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs whitespace-nowrap cursor-pointer ${active ? 'bg-white text-black font-semibold shadow-sm border border-zinc-200' : 'text-zinc-600 hover:text-black'}`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
                {t.badge ? <span className={`min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold flex items-center justify-center ${t.warn ? 'bg-red-600 text-white' : 'bg-zinc-800 text-white'}`}>{t.badge}</span> : null}
              </button>
            );
          })}
        </nav>
        <div className="flex items-center gap-2 lg:ml-auto">
          <form onSubmit={search} className="relative flex-1 min-w-0 lg:flex-none" role="search">
            <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input aria-label="Search deals" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Search name, company, email, phone" maxLength={100} className="pl-8 pr-3 py-2 bg-white border border-zinc-200 rounded-xl text-xs text-black placeholder-zinc-500 w-full lg:w-72" />
          </form>
          {canEdit && <button type="button" onClick={() => setAdding(true)} className={`${primaryBtn} flex items-center gap-1 whitespace-nowrap`}><Plus className="h-3.5 w-3.5" /> New deal</button>}
        </div>
      </div>

      {(notice || error) && (
        <div className="shrink-0 [&>div]:mb-0">
          <SuccessNote message={notice} />
          <ErrorNote message={error} />
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col">
        {view === 'home' && <CrmHome {...common} stats={stats} />}
        {view === 'pipeline' && <PipelineView {...common} onViewStage={(stage) => { setListPreset({ stage, filter: '' }); go('/crm/list'); }} />}
        {view === 'list' && <ListView {...common} preset={listPreset} />}
        {view === 'activities' && <ActivitiesView {...common} />}
        {view === 'reports' && <ReportsView {...common} />}
        {view === 'approvals' && <ApprovalsView {...common} />}
        {view === 'record' && <DealRecord {...common} dealId={seg[1]} onOpenCustomer={onSelectCustomer} />}
        {!['home', 'pipeline', 'list', 'activities', 'reports', 'approvals', 'record'].includes(view) && (
          <p className="text-xs text-zinc-500 p-6">This CRM page does not exist. <button type="button" className="underline cursor-pointer" onClick={() => go('/crm')}>Go to CRM home</button></p>
        )}
      </div>

      <NewDealDialog open={adding} staffList={staffList} onClose={() => setAdding(false)} onOpenDeal={(id) => { setAdding(false); openDeal(id); }} onCreated={(id) => { setAdding(false); setNotice('Deal added.'); bump(); openDeal(id); }} />
      <ScheduleDialog target={scheduleTarget} staffList={staffList} onClose={() => setScheduleTarget(null)} onDone={(m) => { setScheduleTarget(null); setNotice(m); bump(); }} />
    </div>
  );
};
