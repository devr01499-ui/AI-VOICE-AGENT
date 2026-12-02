/**
 * Invoice requests. Approvers (owner/admin/finance) see what waits for them; everyone sees the
 * history (approved links, paid or not) so sales can follow up.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { adminFetch } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { fmtDateTime, inr } from '../../lib/format';
import { ErrorNote } from '../../components/Dialog';
import { InvoiceApprovals } from '../../components/crm/CrmPanels';
import { EmptyState, Panel } from '../../components/crm/ui';
import { InvoiceRequest } from '../../lib/crm';
import type { CrmViewProps } from '../CrmPage';

const STATUS = ['all', 'pending', 'approved', 'rejected', 'cancelled'] as const;

export const ApprovalsView: React.FC<CrmViewProps> = ({ openDeal, notify, version }) => {
  const { staff, hasPermission } = useAuth();
  const canApprove = hasPermission('crm:invoice_approve');
  const [pending, setPending] = useState<InvoiceRequest[]>([]);
  const [history, setHistory] = useState<InvoiceRequest[]>([]);
  const [status, setStatus] = useState<(typeof STATUS)[number]>('all');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const [p, h] = await Promise.all([
        canApprove ? adminFetch<{ data: InvoiceRequest[] }>('/api/v2/admin/crm/invoice-requests?status=pending') : Promise.resolve({ data: [] as InvoiceRequest[] }),
        adminFetch<{ data: InvoiceRequest[] }>(`/api/v2/admin/crm/invoice-requests?status=${status}`),
      ]);
      setPending(p.data);
      setHistory(h.data);
    } catch (err: any) {
      setError(err?.message || 'Could not load invoice requests');
    }
  }, [canApprove, status]);
  useEffect(() => { load(); }, [load, version]);

  const state = (r: InvoiceRequest) => (r.paymentLink?.status === 'paid' ? 'paid' : r.status === 'approved' ? `link ${r.paymentLink?.status || 'sent'}` : r.status);
  return (
    <div className="flex flex-col gap-3 flex-1 min-h-0">
      <ErrorNote message={error} />
      <div className={`grid grid-cols-1 ${canApprove ? 'xl:grid-cols-[420px_minmax(0,1fr)]' : ''} gap-3 flex-1 min-h-0`}>
      {canApprove && (
        <div className="min-h-0 overflow-y-auto">
          <InvoiceApprovals items={pending} myStaffId={staff?.id} myRole={staff?.role} onOpen={openDeal} onChanged={(msg) => notify(msg)} />
        </div>
      )}
      <Panel title="Invoice requests" className="min-h-[300px] xl:min-h-0" bodyClass="flex-1 overflow-auto"
        actions={
          <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as (typeof STATUS)[number])} className="px-2 py-1 border border-zinc-200 rounded-lg bg-white text-xs">
            {STATUS.map((s) => <option key={s} value={s}>{s === 'all' ? 'All' : s[0].toUpperCase() + s.slice(1)}</option>)}
          </select>
        }>
        {history.length === 0 ? <EmptyState>No invoice requests yet. Request one from a deal once the customer has an account.</EmptyState> : (
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-zinc-50 text-[10px] uppercase font-mono text-zinc-600"><tr>{['Deal', 'Plan', 'Amount', 'Status', 'Requested', 'Decided'].map((h) => <th key={h} className="text-left px-4 py-2 whitespace-nowrap">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-zinc-100">
              {history.map((r) => (
                <tr key={r.id} className="hover:bg-zinc-50">
                  <td className="px-4 py-2"><button type="button" onClick={() => openDeal(r.dealId)} className="font-semibold text-black hover:underline cursor-pointer text-left">{r.deal.title}</button></td>
                  <td className="px-4 py-2 whitespace-nowrap">{r.planName}{r.discountPercent ? ` · ${r.discountPercent}% off` : ''}</td>
                  <td className="px-4 py-2 tabular-nums whitespace-nowrap">{r.amountInr != null ? inr(r.amountInr) : '—'}</td>
                  <td className="px-4 py-2 whitespace-nowrap"><span className={`px-2 py-0.5 rounded-full border text-[10px] uppercase font-mono ${state(r) === 'paid' ? 'border-green-300 bg-green-50 text-green-800' : r.status === 'pending' ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-zinc-300 bg-zinc-100 text-zinc-700'}`}>{state(r)}</span></td>
                  <td className="px-4 py-2 text-zinc-700 whitespace-nowrap">{fmtDateTime(r.createdAt)}<div className="text-[10px] text-zinc-500">{r.requestedByEmail}</div></td>
                  <td className="px-4 py-2 text-zinc-700 whitespace-nowrap">{r.decidedAt ? fmtDateTime(r.decidedAt) : '—'}<div className="text-[10px] text-zinc-500">{r.decidedByEmail || ''}</div></td>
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
