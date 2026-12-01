import React, { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { adminFetch } from '../lib/api';
import { inr } from '../lib/format';
import { ErrorNote } from './Dialog';

interface Totals { gross: number; refunded: number; net: number; count: number; customers: number; avg: number }
export interface PaymentSummary {
  range: { from: string | null; to: string | null };
  totals: Totals;
  newCustomers: Totals;
  repeatCustomers: Totals;
  refundPending: { count: number; amount: number };
  byMonth: Array<Totals & { month: string }>;
  byPlan: Array<Totals & { plan: string }>;
  bySource: Array<Totals & { source: string }>;
  gst: { invoices: number; taxable: number; gst: number; gstOnRefunded: number; paymentsWithoutInvoice: number };
  topCustomers: Array<Totals & { userId: string; email: string | null; name: string | null }>;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;
export const planLabel = (p: string) => (p === 'phone_number' ? 'Phone number' : p.charAt(0).toUpperCase() + p.slice(1));
const SOURCE_LABELS: Record<string, string> = {
  self_serve: 'Self-serve checkout',
  admin: 'Staff payment link',
  reconciliation: 'Found by the payment check',
  number_purchase: 'Number purchase (payment case)',
};
export const sourceLabel = (s: string) => SOURCE_LABELS[s] || s;
/** ₹1,23,456 -> "₹1.2L" on the chart axis (Indian units). */
const compactInr = (v: number) => (v >= 1e7 ? `₹${Number((v / 1e7).toFixed(2))}Cr` : v >= 1e5 ? `₹${Number((v / 1e5).toFixed(2))}L` : v >= 1e3 ? `₹${Number((v / 1e3).toFixed(1))}k` : `₹${v}`);

const Tile: React.FC<{ label: string; value: string; sub?: string }> = ({ label, value, sub }) => (
  <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-4 min-w-0">
    <div className="text-[11px] font-mono uppercase text-zinc-400">{label}</div>
    <div className="text-xl font-bold font-mono text-white mt-2 break-words">{value}</div>
    {sub && <div className="text-[11px] text-zinc-500 mt-1">{sub}</div>}
  </div>
);

/** One ranked magnitude: label, bar (share of the largest), value. */
const RankRow: React.FC<{ label: string; value: number; max: number; note: string }> = ({ label, value, max, note }) => (
  <div className="space-y-1">
    <div className="flex items-baseline justify-between gap-3 text-xs">
      <span className="text-zinc-200 truncate">{label}</span>
      <span className="font-mono text-white shrink-0">{inr(value)}</span>
    </div>
    <div className="h-1.5 rounded-full bg-zinc-900 overflow-hidden">
      <div className="h-full rounded-full bg-white" style={{ width: `${max > 0 ? Math.max(2, (value / max) * 100) : 0}%` }} />
    </div>
    <div className="text-[10px] text-zinc-500">{note}</div>
  </div>
);

export const PaymentAnalysis: React.FC<{ query: string; onSelectCustomer?: (id: string) => void; onPlans?: (plans: string[]) => void }> = ({ query, onSelectCustomer, onPlans }) => {
  const [data, setData] = useState<PaymentSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showTable, setShowTable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    adminFetch<{ data: PaymentSummary }>(`/api/v2/admin/payments/summary?${query}`)
      .then((res) => {
        if (cancelled) return;
        setData(res.data);
        onPlans?.(res.data.byPlan.map((p) => p.plan));
      })
      .catch((err) => { if (!cancelled) setError(err?.message || 'Could not load the analysis'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  if (error) return <ErrorNote message={error} />;
  if (!data) {
    return <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-6 text-xs text-zinc-500">Loading the analysis…</div>;
  }

  const t = data.totals;
  const maxPlan = Math.max(0, ...data.byPlan.map((p) => p.net));
  const maxSource = Math.max(0, ...data.bySource.map((p) => p.net));
  const chart = data.byMonth.map((m) => ({ ...m, label: monthLabel(m.month) }));

  return (
    <section className={`space-y-4 ${loading ? 'opacity-60' : ''}`} aria-busy={loading} aria-label="Payment analysis">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Tile label="Received" value={inr(t.gross)} sub={`${t.count.toLocaleString('en-IN')} payments · avg ${inr(t.avg)}`} />
        <Tile label="Refunded" value={inr(t.refunded)} sub={data.refundPending.count ? `${data.refundPending.count} refund(s) in progress (${inr(data.refundPending.amount)})` : 'No refunds in progress'} />
        <Tile label="Net revenue" value={inr(t.net)} sub={`${t.customers.toLocaleString('en-IN')} paying customers`} />
        <Tile label="GST on invoices" value={inr(data.gst.gst)} sub={`${data.gst.invoices} invoices · taxable ${inr(data.gst.taxable)}`} />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 bg-zinc-950 border border-zinc-800 rounded-2xl p-5 min-w-0">
          <div className="flex items-center justify-between gap-3 mb-3">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300 font-mono">Net revenue by month (IST)</h3>
              <p className="text-[11px] text-zinc-500 mt-0.5">Refunds are counted in the month of the original payment.</p>
            </div>
            <button type="button" onClick={() => setShowTable((v) => !v)} className="text-[11px] text-zinc-400 hover:text-white underline cursor-pointer shrink-0">
              {showTable ? 'Show chart' : 'Show table'}
            </button>
          </div>
          {chart.length === 0 ? (
            <p className="text-xs text-zinc-500 py-10 text-center">No payments in this period.</p>
          ) : showTable ? (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-zinc-300 min-w-[480px]">
                <thead className="text-[11px] text-zinc-500 font-mono uppercase text-left">
                  <tr><th className="py-2">Month</th><th className="py-2 text-right">Payments</th><th className="py-2 text-right">Received</th><th className="py-2 text-right">Refunded</th><th className="py-2 text-right">Net</th></tr>
                </thead>
                <tbody className="divide-y divide-zinc-900">
                  {data.byMonth.map((m) => (
                    <tr key={m.month}>
                      <td className="py-2">{monthLabel(m.month)}</td>
                      <td className="py-2 text-right font-mono">{m.count}</td>
                      <td className="py-2 text-right font-mono">{inr(m.gross)}</td>
                      <td className="py-2 text-right font-mono">{inr(m.refunded)}</td>
                      <td className="py-2 text-right font-mono text-white">{inr(m.net)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chart} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke="#27272a" />
                  <XAxis dataKey="label" stroke="#71717a" fontSize={11} tickLine={false} axisLine={false} />
                  <YAxis stroke="#71717a" fontSize={11} tickLine={false} axisLine={false} tickFormatter={compactInr} width={56} />
                  <Tooltip
                    cursor={{ fill: 'rgba(255,255,255,0.06)' }}
                    contentStyle={{ backgroundColor: '#09090b', border: '1px solid #3f3f46', borderRadius: 12, fontSize: 11 }}
                    labelStyle={{ color: '#fafafa' }}
                    formatter={(value: number, _name, item: any) => [`${inr(value)} net · ${inr(item?.payload?.gross)} received · ${inr(item?.payload?.refunded)} refunded · ${item?.payload?.count} payments`, 'Net revenue']}
                  />
                  <Bar dataKey="net" name="Net revenue" fill="#fafafa" radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-5 space-y-4 min-w-0">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300 font-mono">New vs repeat customers</h3>
          <RankRow label="First payment (new customer)" value={data.newCustomers.net} max={Math.max(data.newCustomers.net, data.repeatCustomers.net)} note={`${data.newCustomers.count} payments`} />
          <RankRow label="Repeat payment (renewal, upgrade, number)" value={data.repeatCustomers.net} max={Math.max(data.newCustomers.net, data.repeatCustomers.net)} note={`${data.repeatCustomers.count} payments`} />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300 font-mono pt-2">How they paid</h3>
          {data.bySource.length === 0 ? <p className="text-xs text-zinc-500">No payments.</p> : data.bySource.map((s) => (
            <RankRow key={s.source} label={sourceLabel(s.source)} value={s.net} max={maxSource} note={`${s.count} payments`} />
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-5 space-y-3 min-w-0">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300 font-mono">Net revenue by plan</h3>
          {data.byPlan.length === 0 ? <p className="text-xs text-zinc-500">No payments.</p> : data.byPlan.map((p) => (
            <RankRow key={p.plan} label={planLabel(p.plan)} value={p.net} max={maxPlan} note={`${p.count} payments · ${inr(p.gross)} received${p.refunded ? ` · ${inr(p.refunded)} refunded` : ''}`} />
          ))}
          {data.gst.paymentsWithoutInvoice > 0 && (
            <p className="text-[11px] text-zinc-500 pt-1">{data.gst.paymentsWithoutInvoice} payment(s) in this view have no GST invoice record (for example phone-number purchases).</p>
          )}
        </div>
        <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-5 min-w-0">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300 font-mono mb-3">Top customers (net)</h3>
          {data.topCustomers.length === 0 ? <p className="text-xs text-zinc-500">No payments.</p> : (
            <ol className="divide-y divide-zinc-900">
              {data.topCustomers.map((c, i) => (
                <li key={c.userId} className="py-2 flex items-center justify-between gap-3 text-xs min-w-0">
                  <button type="button" onClick={() => onSelectCustomer?.(c.userId)} className="text-left min-w-0 cursor-pointer group">
                    <span className="text-zinc-500 font-mono mr-2">{i + 1}.</span>
                    <span className="text-white group-hover:underline">{c.name || 'Customer'}</span>
                    <span className="block text-[11px] text-zinc-500 font-mono truncate">{c.email || c.userId}</span>
                  </button>
                  <span className="font-mono text-white shrink-0 text-right">{inr(c.net)}<span className="block text-[10px] text-zinc-500">{c.count} payments</span></span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </section>
  );
};
