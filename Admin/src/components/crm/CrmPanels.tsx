import React, { useState } from 'react';
import { adminFetch } from '../../lib/api';
import { fmtDateTime, inr } from '../../lib/format';
import { Dialog, ErrorNote, fieldClass, labelClass, primaryBtn, secondaryBtn, dangerBtn } from '../Dialog';
import { Appointment, InvoiceRequest, KIND_LABEL } from '../../lib/crm';
import { BellRing, ReceiptText } from 'lucide-react';

/** My reminders: overdue first (red), then today and the next 14 days. */
export const MyReminders: React.FC<{ items: Appointment[]; onOpen: (dealId: string) => void; onChanged: () => void }> = ({ items, onOpen, onChanged }) => {
  const [error, setError] = useState<string | null>(null);
  const now = Date.now();
  const done = async (id: string) => {
    try {
      setError(null);
      await adminFetch(`/api/v2/admin/crm/appointments/${id}/done`, { method: 'POST', body: JSON.stringify({ done: true }) });
      onChanged();
    } catch (err: any) {
      setError(err?.message || 'Could not update the reminder');
    }
  };
  return (
    <section className="bg-zinc-950 border border-zinc-800 rounded-2xl p-4 min-w-0" aria-label="My reminders">
      <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300 font-mono flex items-center gap-2 mb-3"><BellRing className="h-3.5 w-3.5" /> My reminders</h2>
      <ErrorNote message={error} />
      {items.length === 0 ? (
        <p className="text-xs text-zinc-500">Nothing due in the next 14 days.</p>
      ) : (
        <ul className="space-y-2 max-h-72 overflow-y-auto pr-1">
          {items.map((a) => {
            const overdue = new Date(a.dueAt).getTime() < now;
            return (
              <li key={a.id} className={`flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${overdue ? 'border-red-800/60 bg-red-950/30' : 'border-zinc-800'}`}>
                <button type="button" onClick={() => onOpen(a.dealId)} className="text-left min-w-0 cursor-pointer group">
                  <span className={`font-semibold ${overdue ? 'text-red-300' : 'text-white'} group-hover:underline`}>{KIND_LABEL[a.kind] || a.kind} · {a.deal?.title}</span>
                  <span className="block text-[11px] text-zinc-400">{overdue ? 'Overdue · ' : ''}{fmtDateTime(a.dueAt)}{a.deal?.phone ? ` · ${a.deal.phone}` : ''}</span>
                  {a.note && <span className="block text-[11px] text-zinc-500 truncate">{a.note}</span>}
                </button>
                <button type="button" onClick={() => done(a.id)} className="text-[11px] underline text-zinc-300 hover:text-white cursor-pointer shrink-0">Done</button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};

/** Invoice requests waiting for owner/admin/finance. Approve creates the payment link. */
export const InvoiceApprovals: React.FC<{ items: InvoiceRequest[]; myStaffId?: string; myRole?: string; onOpen: (dealId: string) => void; onChanged: (msg: string) => void }> = ({ items, myStaffId, myRole, onOpen, onChanged }) => {
  const [target, setTarget] = useState<{ req: InvoiceRequest; decision: 'approve' | 'reject' } | null>(null);
  const [note, setNote] = useState('');
  const [days, setDays] = useState('7');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const decide = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!target) return;
    try {
      setBusy(true);
      setError(null);
      const res = await adminFetch<{ data: { testMode?: boolean } }>(`/api/v2/admin/crm/invoice-requests/${target.req.id}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision: target.decision, note: note.trim() || undefined, expiresInDays: Number(days) }),
      });
      setTarget(null);
      onChanged(target.decision === 'approve'
        ? `Approved: the payment link was created and sent to the customer by Razorpay${res.data?.testMode ? ' (test mode)' : ''}.`
        : 'Invoice request rejected.');
    } catch (err: any) {
      setError(err?.message || 'Could not record the decision');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="bg-zinc-950 border border-zinc-800 rounded-2xl p-4 min-w-0" aria-label="Invoice approvals">
      <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300 font-mono flex items-center gap-2 mb-3"><ReceiptText className="h-3.5 w-3.5" /> Invoice requests to approve</h2>
      {items.length === 0 ? (
        <p className="text-xs text-zinc-500">Nothing waiting.</p>
      ) : (
        <ul className="space-y-2 max-h-72 overflow-y-auto pr-1">
          {items.map((r) => {
            const own = r.requestedByStaffId === myStaffId && myRole !== 'owner';
            return (
              <li key={r.id} className="rounded-lg border border-zinc-800 px-3 py-2 text-xs space-y-1">
                <button type="button" onClick={() => onOpen(r.dealId)} className="text-left font-semibold text-white hover:underline cursor-pointer">{r.deal.title}</button>
                <div className="text-zinc-300">{r.planName}{r.discountPercent ? ` · ${r.discountPercent}% off` : ''} · <strong className="text-white">{r.amountInr != null ? inr(r.amountInr) : 'price unavailable'}</strong></div>
                <div className="text-[11px] text-zinc-500">by {r.requestedByEmail} · {fmtDateTime(r.createdAt)}{r.note ? ` · “${r.note}”` : ''}</div>
                {r.status === 'processing' ? (
                  <div className="text-[11px] text-amber-300">Creating the payment link…</div>
                ) : own ? (
                  <div className="text-[11px] text-zinc-500">Your own request: someone else approves it.</div>
                ) : (
                  <div className="flex gap-2 pt-1">
                    <button type="button" onClick={() => { setTarget({ req: r, decision: 'approve' }); setNote(''); setDays('7'); setError(null); }} className={primaryBtn}>Approve</button>
                    <button type="button" onClick={() => { setTarget({ req: r, decision: 'reject' }); setNote(''); setError(null); }} className={secondaryBtn}>Reject</button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <Dialog
        open={target !== null}
        onClose={() => { if (!busy) setTarget(null); }}
        title={target?.decision === 'approve' ? 'Approve and send the payment link?' : 'Reject this invoice request?'}
        description={target?.decision === 'approve'
          ? `Razorpay sends ${target ? (target.req.amountInr != null ? inr(target.req.amountInr) : '') : ''} for ${target?.req.planName} to the customer. The GST invoice is issued automatically when it is paid. Your discount limit applies.`
          : 'The salesperson sees your reason on the card.'}
      >
        <ErrorNote message={error} />
        <form onSubmit={decide} className="space-y-4">
          {target?.decision === 'approve' && (
            <label className="block"><span className={labelClass}>Link expires in (days)</span>
              <select value={days} onChange={(e) => setDays(e.target.value)} className={fieldClass}>
                {[1, 3, 7, 14, 30].map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </label>
          )}
          <label className="block"><span className={labelClass}>{target?.decision === 'reject' ? 'Reason (required)' : 'Note (optional)'}</span>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} className={fieldClass} />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setTarget(null)} className={secondaryBtn} disabled={busy}>Cancel</button>
            <button type="submit" className={target?.decision === 'approve' ? primaryBtn : dangerBtn} disabled={busy || (target?.decision === 'reject' && note.trim().length < 3)}>
              {busy ? 'Working…' : target?.decision === 'approve' ? 'Approve & send link' : 'Reject'}
            </button>
          </div>
        </form>
      </Dialog>
    </section>
  );
};
