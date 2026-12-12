import React, { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { adminFetch } from '../lib/api';
import { Dialog, ErrorNote, SuccessNote, dangerBtn, fieldClass, labelClass, secondaryBtn } from './Dialog';

interface Preview {
  id: string;
  email: string;
  name: string | null;
  payments: { count: number; amountInr: number };
  numbers: number;
  calls: number;
  agents: number;
  carrierSubAccounts: { carrier: string; id: string }[];
  protected: string | null;
}

interface Outcome {
  outcome: 'deleted' | 'skipped' | 'failed';
  numbersReleased: string[];
  carrierSubAccounts: { carrier: string; id: string }[];
}

const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/**
 * Owner and admin (customers:delete): "Delete user" on a customer's page. Deletes the account completely:
 * login, numbers (returned to the carrier), agents, calls, recordings, knowledge base, KYC files, payments
 * and invoices. Server: GET/POST /api/v2/admin/customers/:id/delete-preview | /delete (admin/testCleanup.ts).
 */
export const DeleteCustomer: React.FC<{ customerId: string; onDeleted: () => void }> = ({ customerId, onDeleted }) => {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [ackPayments, setAckPayments] = useState(false);
  const [done, setDone] = useState<Outcome | null>(null);

  const start = async () => {
    setOpen(true);
    setLoading(true);
    setError(null);
    try {
      const res = await adminFetch<{ success: boolean; data: Preview }>(`/api/v2/admin/customers/${customerId}/delete-preview`);
      setPreview(res.data);
    } catch (err: any) {
      setError(err?.message || 'The customer could not be loaded.');
    } finally {
      setLoading(false);
    }
  };

  const close = () => {
    if (busy) return;
    if (done) { onDeleted(); return; }
    setOpen(false);
    setPreview(null);
    setReason('');
    setTyped('');
    setAckPayments(false);
    setError(null);
  };

  const hasPayments = (preview?.payments.count || 0) > 0;
  const emailOk = !!preview && typed.trim().toLowerCase() === preview.email.trim().toLowerCase();
  const canDelete = !!preview && !preview.protected && emailOk && reason.trim().length >= 5 && (!hasPayments || ackPayments) && !busy;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canDelete) return;
    setBusy(true);
    setError(null);
    try {
      const res = await adminFetch<{ success: boolean; data: Outcome }>(`/api/v2/admin/customers/${customerId}/delete`, {
        method: 'POST',
        body: JSON.stringify({ confirmEmail: typed.trim(), reason: reason.trim(), deletePayments: ackPayments }),
      });
      setDone(res.data);
    } catch (err: any) {
      setError(err?.message || 'The customer could not be deleted.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={start}
        data-testid="delete-customer"
        className="px-3 py-2 bg-white hover:bg-red-50 text-red-700 border border-red-300 rounded-xl text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
      >
        <Trash2 className="h-3.5 w-3.5" />
        <span>Delete user</span>
      </button>

      <Dialog open={open} title={done ? 'Customer deleted' : 'Delete this customer completely?'} onClose={close}>
        {loading && <p className="text-xs text-zinc-600">Loading…</p>}
        {!loading && !preview && <ErrorNote message={error} />}

        {done && (
          <div className="space-y-3" data-testid="delete-customer-done">
            <SuccessNote message="The account and all of its data were deleted. This was recorded in the audit log." />
            {done.numbersReleased.length > 0 && (
              <p className="text-xs text-zinc-700">Numbers returned to the carrier: {done.numbersReleased.join(', ')}</p>
            )}
            {done.carrierSubAccounts.length > 0 && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900" data-testid="delete-customer-subaccounts">
                <p className="font-semibold mb-1">Delete this carrier sub-account by hand in the carrier's console:</p>
                <ul className="list-disc pl-4 font-mono break-all">
                  {done.carrierSubAccounts.map((s) => <li key={s.id}>{s.carrier}: {s.id}</li>)}
                </ul>
              </div>
            )}
            <div className="flex justify-end">
              <button type="button" onClick={close} className={secondaryBtn}>Back to customers</button>
            </div>
          </div>
        )}

        {!done && preview && (
          <form onSubmit={submit} className="space-y-4">
            <div className="text-xs text-zinc-700 space-y-1">
              <p className="font-semibold text-black break-all">{preview.name ? `${preview.name} · ` : ''}{preview.email}</p>
              <p>
                This deletes the login and everything in the account: {preview.agents} agent(s), {preview.calls} call(s) with
                recordings and transcripts, {preview.numbers} phone number(s) (returned to the carrier), contacts, campaigns,
                knowledge base, KYC documents and minutes. It cannot be undone.
              </p>
            </div>

            {preview.protected && <ErrorNote message={preview.protected} />}

            {!preview.protected && (
              <>
                {hasPayments && (
                  <label className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-900 cursor-pointer">
                    <input type="checkbox" checked={ackPayments} onChange={(e) => setAckPayments(e.target.checked)} className="mt-0.5" data-testid="delete-customer-ack" />
                    <span>
                      This account has {preview.payments.count} payment(s) totalling {inr(preview.payments.amountInr)}. Their payment
                      records and tax invoices are deleted too and leave revenue. If these were real payments, GST law needs the
                      invoices kept for 8 years; download them first.
                    </span>
                  </label>
                )}

                <div>
                  <label className={labelClass} htmlFor="delete-reason">Reason</label>
                  <textarea id="delete-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} rows={2} className={fieldClass} placeholder="Why is this account being deleted?" />
                </div>
                <div>
                  <label className={labelClass} htmlFor="delete-email">Type the customer's email to confirm</label>
                  <input id="delete-email" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className={fieldClass} placeholder={preview.email} />
                </div>
              </>
            )}

            <ErrorNote message={error} />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={close} className={secondaryBtn} disabled={busy}>Cancel</button>
              {!preview.protected && (
                <button type="submit" className={dangerBtn} disabled={!canDelete} data-testid="delete-customer-confirm">
                  {busy ? 'Deleting…' : 'Delete user'}
                </button>
              )}
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
};
