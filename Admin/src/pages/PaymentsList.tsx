import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { adminDownload, adminFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { fmtDateTime, inr } from '../lib/format';
import { ErrorNote, SuccessNote } from '../components/Dialog';
import { RefundDialog, RefundTarget } from '../components/RefundDialog';
import { PaymentIssues } from '../components/PaymentIssues';
import { PaymentAnalysis, planLabel, sourceLabel } from '../components/PaymentAnalysis';
import { CreditCard, ChevronLeft, ChevronRight, Download, ExternalLink, Search } from 'lucide-react';

interface PaymentsListProps {
  onSelectCustomer?: (customerId: string) => void;
}

const STATUS_FILTERS: Array<[string, string]> = [
  ['all', 'All statuses'],
  ['completed', 'Completed'],
  ['refund_pending', 'Refund in progress'],
  ['refunded', 'Refunded'],
];
const SOURCE_FILTERS: Array<[string, string]> = [
  ['all', 'All channels'],
  ['self_serve', 'Self-serve checkout'],
  ['admin', 'Staff payment link'],
  ['reconciliation', 'Found by the payment check'],
  ['number_purchase', 'Number purchase (payment case)'],
];
const BASE_PLANS = ['starter', 'startup', 'growth', 'enterprise', 'trial', 'phone_number'];

type RangeKey = 'month' | 'last_month' | '3m' | 'fy' | '12m' | 'all' | 'custom';
const RANGES: Array<[RangeKey, string]> = [
  ['month', 'This month'],
  ['last_month', 'Last month'],
  ['3m', 'Last 3 months'],
  ['fy', 'This financial year'],
  ['12m', 'Last 12 months'],
  ['all', 'All time'],
  ['custom', 'Custom dates'],
];

/** Today's calendar date in India, as YYYY-MM-DD. */
function istToday(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}
const ymd = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);

/** The IST date range of a preset; the server reads the same YYYY-MM-DD days in IST. */
function rangeOf(key: RangeKey, custom: { from: string; to: string }): { from: string; to: string } {
  const today = istToday();
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7)) - 1;
  switch (key) {
    case 'month': return { from: ymd(y, m, 1), to: today };
    case 'last_month': return { from: ymd(y, m - 1, 1), to: ymd(y, m, 0) };
    case '3m': return { from: ymd(y, m - 2, 1), to: today };
    case 'fy': return { from: ymd(m >= 3 ? y : y - 1, 3, 1), to: today }; // Indian FY starts 1 April
    case '12m': return { from: ymd(y, m - 11, 1), to: today };
    case 'all': return { from: '', to: '' };
    default: return custom;
  }
}

const statusClass = (s: string) =>
  s === 'completed' || s === 'paid'
    ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
    : s === 'refunded'
      ? 'bg-zinc-800 text-zinc-300 border border-zinc-700'
      : 'bg-amber-500/10 text-amber-400 border border-amber-500/20';

const selectClass = 'px-3 py-2 bg-black border border-zinc-800 rounded-xl text-xs text-white';

export const PaymentsList: React.FC<PaymentsListProps> = ({ onSelectCustomer }) => {
  const { hasPermission } = useAuth();
  const canRefund = hasPermission('refunds:manage');
  const canAnalyse = hasPermission('payments:analytics');
  const canExport = hasPermission('exports:csv');
  const [payments, setPayments] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [refundTarget, setRefundTarget] = useState<RefundTarget | null>(null);
  const [exporting, setExporting] = useState(false);

  const [rangeKey, setRangeKey] = useState<RangeKey>('all');
  const [custom, setCustom] = useState<{ from: string; to: string }>(() => rangeOf('month', { from: '', to: '' }));
  const [status, setStatus] = useState('all');
  const [plan, setPlan] = useState('all');
  const [source, setSource] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [plans, setPlans] = useState<string[]>(BASE_PLANS);

  // Search runs 400 ms after the last key press.
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 400);
    return () => clearTimeout(t);
  }, [searchInput]);

  const range = rangeOf(rangeKey, custom);
  const customInvalid = rangeKey === 'custom' && Boolean(range.from && range.to && range.from > range.to);
  const filterQuery = useMemo(() => {
    const p = new URLSearchParams();
    if (range.from) p.set('from', range.from);
    if (range.to) p.set('to', range.to);
    if (search) p.set('q', search);
    if (status !== 'all') p.set('status', status);
    if (plan !== 'all') p.set('plan', plan);
    if (source !== 'all') p.set('source', source);
    return p.toString();
  }, [range.from, range.to, search, status, plan, source]);

  useEffect(() => { setPage(1); }, [filterQuery]);

  const fetchPayments = useCallback(async () => {
    if (customInvalid) return;
    try {
      setLoading(true);
      setError(null);
      const res = await adminFetch<{
        success: boolean;
        data: any[];
        pagination: { page: number; limit: number; total: number; totalPages: number };
      }>(`/api/v2/admin/payments?page=${page}&limit=25${filterQuery ? `&${filterQuery}` : ''}`);
      setPayments(res.data || []);
      setTotalPages(Math.max(1, res.pagination?.totalPages || 1));
      setTotalCount(res.pagination?.total || 0);
    } catch (err: any) {
      setError(err?.message || 'Failed to load payments');
    } finally {
      setLoading(false);
    }
  }, [page, filterQuery, customInvalid]);

  useEffect(() => { fetchPayments(); }, [fetchPayments]);

  const exportCsv = async () => {
    try {
      setExporting(true);
      setError(null);
      await adminDownload(`/api/v2/admin/exports/payments${filterQuery ? `?${filterQuery}` : ''}`, 'claritiy_payments.csv');
    } catch (err: any) {
      setError(err?.message || 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  const planOptions = Array.from(new Set([...BASE_PLANS, ...plans]));

  return (
    <div className="space-y-6 min-w-0">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-white flex items-center gap-2">
            <CreditCard className="h-5 w-5 text-white" />
            <span>Payments & GST Invoices</span>
          </h1>
          <p className="text-xs text-slate-400 mt-1">Every payment the platform received, with its invoice. Dates and months are in IST.</p>
        </div>
        {canExport && (
          <button type="button" onClick={exportCsv} disabled={exporting || customInvalid} className="self-start px-3 py-2 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded-xl text-xs text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
            <Download className="h-3.5 w-3.5" /> {exporting ? 'Preparing…' : 'Export CSV (this filter)'}
          </button>
        )}
      </div>

      <SuccessNote message={notice} />
      <ErrorNote message={error} />

      <PaymentIssues onSelectCustomer={onSelectCustomer} onChanged={fetchPayments} />

      {/* One filter for the analysis, the records and the export. */}
      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Period">
          {RANGES.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={rangeKey === key}
              onClick={() => setRangeKey(key)}
              className={`px-3 py-1.5 rounded-lg text-xs border cursor-pointer ${rangeKey === key ? 'bg-white text-black border-white font-semibold' : 'bg-black text-zinc-300 border-zinc-800 hover:border-zinc-600'}`}
            >
              {label}
            </button>
          ))}
        </div>
        {rangeKey === 'custom' && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
            <label className="flex items-center gap-2">From <input type="date" value={custom.from} max={istToday()} onChange={(e) => setCustom({ ...custom, from: e.target.value })} className={selectClass} /></label>
            <label className="flex items-center gap-2">To <input type="date" value={custom.to} max={istToday()} onChange={(e) => setCustom({ ...custom, to: e.target.value })} className={selectClass} /></label>
            {customInvalid && <span className="text-red-400">“From” must be on or before “To”.</span>}
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
          <label className="relative sm:col-span-2 lg:col-span-1">
            <span className="sr-only">Search payments</span>
            <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Customer, email, payment ID or invoice no." maxLength={100} className={`${selectClass} w-full pl-8 placeholder-zinc-500`} />
          </label>
          <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} className={selectClass}>
            {STATUS_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <select aria-label="Plan" value={plan} onChange={(e) => setPlan(e.target.value)} className={selectClass}>
            <option value="all">All plans</option>
            {planOptions.map((p) => <option key={p} value={p}>{planLabel(p)}</option>)}
          </select>
          <select aria-label="Channel" value={source} onChange={(e) => setSource(e.target.value)} className={selectClass}>
            {SOURCE_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
      </div>

      {canAnalyse && !customInvalid && (
        <PaymentAnalysis query={filterQuery} onSelectCustomer={onSelectCustomer} onPlans={(p) => setPlans((prev) => Array.from(new Set([...prev, ...p])))} />
      )}

      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
        <div className="px-5 py-3 border-b border-slate-800 text-xs text-slate-400">
          Payment records: <strong className="text-white">{totalCount.toLocaleString('en-IN')}</strong> match this filter
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-slate-300 min-w-[860px]">
            <thead className="bg-slate-950/80 text-[11px] uppercase tracking-wider text-slate-400 font-mono border-b border-slate-800">
              <tr>
                <th className="px-5 py-3.5 font-semibold">Payment / Order ID</th>
                <th className="px-4 py-3.5 font-semibold">Customer</th>
                <th className="px-4 py-3.5 font-semibold">Plan</th>
                <th className="px-4 py-3.5 font-semibold">Amount</th>
                <th className="px-4 py-3.5 font-semibold">Status</th>
                <th className="px-4 py-3.5 font-semibold">GST Invoice</th>
                <th className="px-4 py-3.5 font-semibold">Date</th>
                {canRefund && <th className="px-4 py-3.5 font-semibold text-right">Refund</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {loading ? (
                <tr>
                  <td colSpan={8} className="text-center py-12 text-slate-500">
                    <div className="h-5 w-5 border-2 border-white/20 border-t-white rounded-full animate-spin mx-auto mb-2" />
                    <span>Loading payment transactions...</span>
                  </td>
                </tr>
              ) : payments.length === 0 ? (
                <tr>
                  <td colSpan={8} className="text-center py-12 text-slate-500">No payments match this filter.</td>
                </tr>
              ) : (
                payments.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-800/40 transition-colors">
                    <td className="px-5 py-3.5">
                      <div className="font-mono text-white text-[11px] break-all">{p.paymentId}</div>
                      <div className="font-mono text-slate-500 text-[10px] mt-0.5 break-all">{p.orderId}</div>
                      {p.source && <div className="text-slate-500 text-[10px]">{sourceLabel(p.source)}</div>}
                    </td>
                    <td className="px-4 py-3.5">
                      <button
                        type="button"
                        onClick={() => p.userId && onSelectCustomer?.(p.userId)}
                        className={`text-left text-white font-medium block ${onSelectCustomer && p.userId ? 'cursor-pointer hover:underline' : ''}`}
                      >
                        {p.user?.fullName || 'User'}
                      </button>
                      <div className="text-[11px] text-slate-400 font-mono break-all">{p.user?.email}</div>
                    </td>
                    <td className="px-4 py-3.5 font-medium text-slate-200">{planLabel(String(p.planName || ''))}</td>
                    <td className="px-4 py-3.5 font-mono text-white font-bold">
                      {inr(p.amount)}
                      {Number(p.refundedAmount) > 0 && <div className="text-[10px] text-zinc-400 font-normal">−{inr(p.refundedAmount)} refunded</div>}
                    </td>
                    <td className="px-4 py-3.5">
                      <span className={`text-[10px] px-2 py-0.5 rounded font-mono uppercase font-semibold ${statusClass(p.status)}`}>{String(p.status).split('_').join(' ')}</span>
                    </td>
                    <td className="px-4 py-3.5">
                      {p.invoice ? (
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] text-zinc-300">{p.invoice.invoiceNumber}</span>
                          {p.invoice.pdfUrl && (
                            <a href={p.invoice.pdfUrl} target="_blank" rel="noreferrer" className="text-slate-400 hover:text-white" aria-label="Open invoice PDF">
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      ) : (
                        <span className="text-[10px] text-slate-600 font-mono">No invoice</span>
                      )}
                    </td>
                    <td className="px-4 py-3.5 font-mono text-[11px] text-slate-400">{fmtDateTime(p.createdAt)}</td>
                    {canRefund && (
                      <td className="px-4 py-3.5 text-right">
                        {(p.status === 'completed' || p.status === 'paid') && p.paymentId && Number(p.amount) > 0 ? (
                          <button
                            className="text-[11px] text-red-300 hover:text-white underline cursor-pointer"
                            onClick={() => setRefundTarget({ id: p.id, amount: Number(p.amount), planName: p.planName, paymentId: p.paymentId })}
                          >
                            Refund
                          </button>
                        ) : <span className="text-[10px] text-zinc-600">—</span>}
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="px-5 py-3.5 bg-slate-950/80 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
          <span>
            Page <strong className="text-white">{page}</strong> of <strong className="text-white">{totalPages}</strong>
          </span>
          <div className="flex items-center gap-2">
            <button onClick={() => setPage((x) => Math.max(1, x - 1))} disabled={page <= 1} aria-label="Previous page" className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button onClick={() => setPage((x) => Math.min(totalPages, x + 1))} disabled={page >= totalPages} aria-label="Next page" className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      <RefundDialog
        target={refundTarget}
        onClose={() => setRefundTarget(null)}
        onDone={(msg) => { setRefundTarget(null); setNotice(msg); fetchPayments(); }}
      />
    </div>
  );
};
