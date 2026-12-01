import React, { useCallback, useEffect, useState } from 'react';
import { adminFetch, newRequestKey } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { fmtDate, fmtDateTime, inr, tierLabel } from '../../lib/format';
import { Dialog, ErrorNote, SuccessNote, dangerBtn, fieldClass, labelClass, primaryBtn, secondaryBtn } from '../Dialog';
import {
  CrmStaff, DealDetail, KINDS, KIND_LABEL, SOURCE_LABEL, STAGES, STAGE_LABEL, Stage, inOneHourLocal, stageLabel,
} from '../../lib/crm';
import { ExternalLink, Trash2 } from 'lucide-react';

interface PlanOption { key: string; name: string; priceInr: number }

const sectionTitle = 'text-[11px] font-mono uppercase tracking-wider text-zinc-400 mb-2';
const BUILT_IN_FALLBACK: PlanOption[] = [
  { key: 'starter', name: 'Starter', priceInr: 800 },
  { key: 'startup', name: 'Startup', priceInr: 3799 },
  { key: 'growth', name: 'Growth', priceInr: 10799 },
  { key: 'enterprise', name: 'Enterprise', priceInr: 30799 },
];

const statusClass = (s: string) =>
  s === 'approved' || s === 'paid' ? 'text-emerald-300 border-emerald-700/50 bg-emerald-950/40'
    : s === 'rejected' || s === 'cancelled' || s === 'expired' ? 'text-zinc-400 border-zinc-700 bg-zinc-900'
      : 'text-amber-300 border-amber-700/50 bg-amber-950/30';

export const DealDrawer: React.FC<{
  dealId: string | null;
  staffList: CrmStaff[];
  onClose: () => void;
  onChanged: () => void;
  onOpenCustomer?: (userId: string) => void;
}> = ({ dealId, staffList, onClose, onChanged, onOpenCustomer }) => {
  const { hasPermission } = useAuth();
  const canEdit = hasPermission('crm:edit');
  const canDelete = hasPermission('crm:delete');
  const [deal, setDeal] = useState<DealDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [plans, setPlans] = useState<PlanOption[]>(BUILT_IN_FALLBACK);

  const [move, setMove] = useState<{ stage: Stage | ''; lostReason: string; note: string }>({ stage: '', lostReason: '', note: '' });
  const [form, setForm] = useState({ title: '', contactName: '', company: '', email: '', phone: '', valueInr: '', ownerStaffId: '' });
  const [noteText, setNoteText] = useState('');
  const [appt, setAppt] = useState({ kind: 'follow_up', dueAt: inOneHourLocal(), staffId: '', note: '' });
  const [invoice, setInvoice] = useState({ planKey: 'growth', discountPercent: '0', note: '', key: newRequestKey() });
  const [linkQuery, setLinkQuery] = useState('');
  const [linkResults, setLinkResults] = useState<Array<{ id: string; email: string; fullName: string | null }>>([]);
  const [deleteReason, setDeleteReason] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(async () => {
    if (!dealId) return;
    try {
      setError(null);
      const res = await adminFetch<{ data: DealDetail }>(`/api/v2/admin/crm/deals/${dealId}`);
      const d = res.data;
      setDeal(d);
      setForm({ title: d.title, contactName: d.contactName || '', company: d.company || '', email: d.email || '', phone: d.phone || '', valueInr: d.valueInr == null ? '' : String(d.valueInr), ownerStaffId: d.ownerStaffId || '' });
      setMove({ stage: '', lostReason: '', note: '' });
    } catch (err: any) {
      setError(err?.message || 'Could not open the card');
    }
  }, [dealId]);

  useEffect(() => {
    setDeal(null);
    setNotice(null);
    setConfirmDelete(false);
    setLinkResults([]);
    setLinkQuery('');
    load();
  }, [load]);

  useEffect(() => {
    if (!dealId || !canEdit || !hasPermission('plans:manage')) return;
    adminFetch<{ data: any[]; builtIn: any[] }>('/api/v2/admin/plans')
      .then((res) => {
        const builtIn = (res.builtIn || []).filter((p) => p.purchasable !== false && p.priceInr > 1).map((p) => ({ key: p.key, name: p.name, priceInr: p.priceInr }));
        const custom = (res.data || []).filter((p) => p.active).map((p) => ({ key: p.key, name: `${p.name} (custom${p.customerUserId ? ', one customer' : ''})`, priceInr: p.priceInr, customerUserId: p.customerUserId }));
        setPlans([...builtIn, ...custom] as PlanOption[]);
      })
      .catch(() => { /* the built-in list stays */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dealId, canEdit]);

  /** Runs one action; true when it worked (forms reset only then, so nothing typed is lost). */
  const run = async (fn: () => Promise<unknown>, done: string): Promise<boolean> => {
    try {
      setBusy(true);
      setError(null);
      setNotice(null);
      await fn();
      setNotice(done);
      await load();
      onChanged();
      return true;
    } catch (err: any) {
      setError(err?.message || 'That did not work');
      if (err?.code === 'STAGE_CHANGED') { await load(); onChanged(); }
      return false;
    } finally {
      setBusy(false);
    }
  };

  const api = {
    post: (path: string, body: unknown) => adminFetch(path, { method: 'POST', body: JSON.stringify(body) }),
    patch: (path: string, body: unknown) => adminFetch(path, { method: 'PATCH', body: JSON.stringify(body) }),
  };

  const doMove = (e: React.FormEvent) => {
    e.preventDefault();
    if (!deal || !move.stage) return;
    run(() => api.post(`/api/v2/admin/crm/deals/${deal.id}/move`, { stage: move.stage, fromStage: deal.stage, lostReason: move.lostReason || undefined, note: move.note || undefined }), `Moved to ${STAGE_LABEL[move.stage as Stage]}.`);
  };

  const saveDetails = (e: React.FormEvent) => {
    e.preventDefault();
    if (!deal) return;
    const body: Record<string, unknown> = {};
    const same = (a: string, b: string | null) => a.trim() === (b || '');
    if (!same(form.title, deal.title)) body.title = form.title;
    if (!same(form.contactName, deal.contactName)) body.contactName = form.contactName || null;
    if (!same(form.company, deal.company)) body.company = form.company || null;
    if (!same(form.email, deal.email)) body.email = form.email || null;
    if (!same(form.phone, deal.phone)) body.phone = form.phone || null;
    if (form.valueInr !== (deal.valueInr == null ? '' : String(deal.valueInr))) body.valueInr = form.valueInr === '' ? null : Number(form.valueInr);
    if (form.ownerStaffId !== (deal.ownerStaffId || '')) body.ownerStaffId = form.ownerStaffId || null;
    if (!Object.keys(body).length) { setNotice('Nothing changed.'); return; }
    run(() => api.patch(`/api/v2/admin/crm/deals/${deal.id}`, body), 'Card saved.');
  };

  const searchAccounts = async () => {
    if (linkQuery.trim().length < 2) return;
    try {
      const res = await adminFetch<{ data: any[] }>(`/api/v2/admin/customers?q=${encodeURIComponent(linkQuery.trim())}&limit=8`);
      setLinkResults((res.data || []).map((u) => ({ id: u.id, email: u.email, fullName: u.fullName })));
      if (!res.data?.length) setNotice('No account matches that search.');
    } catch (err: any) {
      setError(err?.message || 'Search failed');
    }
  };

  if (!dealId) return null;
  const pending = deal?.invoiceRequests.find((r) => r.status === 'pending' || r.status === 'processing');
  const selectedPlan = plans.find((p) => p.key === invoice.planKey);
  const discount = Number(invoice.discountPercent) || 0;

  return (
    <Dialog open={Boolean(dealId)} onClose={() => { if (!busy) onClose(); }} title={deal?.title || 'Card'} description={deal ? `${STAGE_LABEL[deal.stage]} · ${SOURCE_LABEL[deal.source] || deal.source} · added ${fmtDate(deal.createdAt)}` : 'Loading…'} wide>
      <ErrorNote message={error} />
      <SuccessNote message={notice} />
      {!deal ? (
        !error && <p className="text-xs text-zinc-500">Loading the card…</p>
      ) : (
        <div className="space-y-6 text-xs text-zinc-300">
          {/* Account */}
          <section className="flex flex-wrap items-center gap-2">
            {deal.account ? (
              <>
                <span className={`px-2 py-0.5 rounded-full border text-[11px] ${['free', 'trial'].includes(deal.account.plan) ? 'border-zinc-700 bg-zinc-900 text-zinc-300' : 'border-emerald-700/50 bg-emerald-950/40 text-emerald-300'}`}>Account · {tierLabel(deal.account.plan)}{deal.account.planExpiresAt ? ` · ends ${fmtDate(deal.account.planExpiresAt)}` : ''}</span>
                {onOpenCustomer && deal.userId && (
                  <button type="button" onClick={() => onOpenCustomer(deal.userId!)} className="inline-flex items-center gap-1 text-zinc-300 hover:text-white underline cursor-pointer">
                    Open Customer 360 <ExternalLink className="h-3 w-3" />
                  </button>
                )}
              </>
            ) : (
              <span className="px-2 py-0.5 rounded-full border border-zinc-700 bg-zinc-900 text-zinc-400 text-[11px]">Prospect · no account yet</span>
            )}
            {deal.lostReason && deal.stage === 'lost' && <span className="text-[11px] text-zinc-400">Lost: {deal.lostReason}</span>}
          </section>

          {/* Move */}
          {canEdit && (
            <form onSubmit={doMove} className="bg-black border border-zinc-800 rounded-xl p-3 space-y-2">
              <div className={sectionTitle}>Move card</div>
              <div className="flex flex-wrap gap-2">
                <select aria-label="Move to stage" value={move.stage} onChange={(e) => setMove({ ...move, stage: e.target.value as Stage })} className={`${fieldClass} sm:w-48`}>
                  <option value="">Move to…</option>
                  {STAGES.filter((s) => s !== deal.stage).map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
                </select>
                <input aria-label="Move note" value={move.note} onChange={(e) => setMove({ ...move, note: e.target.value })} placeholder="Note (optional)" maxLength={2000} className={`${fieldClass} flex-1 min-w-[160px]`} />
                <button type="submit" className={primaryBtn} disabled={busy || !move.stage || (move.stage === 'lost' && move.lostReason.trim().length < 3)}>Move</button>
              </div>
              {move.stage === 'lost' && (
                <input aria-label="Why was it lost" value={move.lostReason} onChange={(e) => setMove({ ...move, lostReason: e.target.value })} placeholder="Why was it lost? (required, e.g. price, chose another vendor, no budget)" maxLength={300} className={fieldClass} />
              )}
            </form>
          )}

          {/* Details */}
          <form onSubmit={saveDetails} className="space-y-3">
            <div className={sectionTitle}>Details</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label><span className={labelClass}>Name / business</span><input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} maxLength={120} disabled={!canEdit} className={fieldClass} /></label>
              <label><span className={labelClass}>Contact person</span><input value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} maxLength={120} disabled={!canEdit} className={fieldClass} /></label>
              <label><span className={labelClass}>Company</span><input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} maxLength={160} disabled={!canEdit} className={fieldClass} /></label>
              <label><span className={labelClass}>Email</span><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} maxLength={254} disabled={!canEdit} className={fieldClass} /></label>
              <label><span className={labelClass}>Phone</span><input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} maxLength={32} inputMode="tel" disabled={!canEdit} className={fieldClass} /></label>
              <label><span className={labelClass}>Expected value (INR)</span><input type="number" min={0} step={1} value={form.valueInr} onChange={(e) => setForm({ ...form, valueInr: e.target.value })} disabled={!canEdit} className={fieldClass} /></label>
              <label className="sm:col-span-2"><span className={labelClass}>Owner</span>
                <select value={form.ownerStaffId} onChange={(e) => setForm({ ...form, ownerStaffId: e.target.value })} disabled={!canEdit} className={fieldClass}>
                  <option value="">Nobody yet</option>
                  {staffList.map((s) => <option key={s.id} value={s.id}>{s.name || s.email} ({s.role})</option>)}
                </select>
              </label>
            </div>
            {deal.phone && <a href={`tel:${deal.phone}`} className="inline-block text-zinc-300 underline">Call {deal.phone}</a>}
            {canEdit && <div className="flex justify-end"><button type="submit" className={secondaryBtn} disabled={busy}>Save details</button></div>}
          </form>

          {/* Link to an account */}
          {canEdit && !deal.userId && (
            <section className="space-y-2">
              <div className={sectionTitle}>Link to the customer’s account</div>
              <p className="text-[11px] text-zinc-500">Needed before an invoice: once the prospect signs up, find their account and link it.</p>
              <div className="flex gap-2">
                <input aria-label="Search accounts" value={linkQuery} onChange={(e) => setLinkQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); searchAccounts(); } }} placeholder="Email, name or phone" className={fieldClass} />
                <button type="button" onClick={searchAccounts} className={secondaryBtn}>Search</button>
              </div>
              {linkResults.map((u) => (
                <div key={u.id} className="flex items-center justify-between gap-2 border border-zinc-800 rounded-lg px-3 py-2">
                  <span className="min-w-0 truncate">{u.fullName || 'Customer'} <span className="text-zinc-500 font-mono">{u.email}</span></span>
                  <button type="button" disabled={busy} onClick={() => run(() => api.patch(`/api/v2/admin/crm/deals/${deal.id}`, { userId: u.id }), 'Card linked to the account.')} className={secondaryBtn}>Link</button>
                </div>
              ))}
            </section>
          )}

          {/* Reminders */}
          <section className="space-y-2">
            <div className={sectionTitle}>Appointments & reminders</div>
            {deal.appointments.length === 0 && <p className="text-zinc-500">None yet.</p>}
            {deal.appointments.map((a) => (
              <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 border border-zinc-800 rounded-lg px-3 py-2">
                <span className={a.doneAt ? 'line-through text-zinc-500' : ''}>
                  <strong className="text-white">{KIND_LABEL[a.kind] || a.kind}</strong> · {fmtDateTime(a.dueAt)} · {a.staffName || 'staff'}{a.note ? ` · ${a.note}` : ''}
                </span>
                {canEdit && (
                  <button type="button" disabled={busy} onClick={() => run(() => api.post(`/api/v2/admin/crm/appointments/${a.id}/done`, { done: !a.doneAt }), a.doneAt ? 'Marked not done.' : 'Marked done.')} className="text-[11px] underline text-zinc-300 hover:text-white cursor-pointer">
                    {a.doneAt ? 'Not done' : 'Done'}
                  </button>
                )}
              </div>
            ))}
            {canEdit && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const due = new Date(appt.dueAt);
                  if (Number.isNaN(due.getTime())) { setError('Pick a date and time.'); return; }
                  run(() => api.post(`/api/v2/admin/crm/deals/${deal.id}/appointments`, { kind: appt.kind, dueAt: due.toISOString(), staffId: appt.staffId || undefined, note: appt.note || undefined }), 'Reminder set. An email goes out 30 minutes before.').then((ok) => ok && setAppt({ kind: 'follow_up', dueAt: inOneHourLocal(), staffId: '', note: '' }));
                }}
                className="grid grid-cols-1 sm:grid-cols-[1fr_1.6fr_1fr_auto] gap-2"
              >
                <select aria-label="Appointment type" value={appt.kind} onChange={(e) => setAppt({ ...appt, kind: e.target.value })} className={fieldClass}>
                  {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                </select>
                <input aria-label="Appointment time" type="datetime-local" value={appt.dueAt} onChange={(e) => setAppt({ ...appt, dueAt: e.target.value })} className={fieldClass} />
                <select aria-label="Who does it" value={appt.staffId} onChange={(e) => setAppt({ ...appt, staffId: e.target.value })} className={fieldClass}>
                  <option value="">Me</option>
                  {staffList.map((s) => <option key={s.id} value={s.id}>{s.name || s.email}</option>)}
                </select>
                <button type="submit" className={secondaryBtn} disabled={busy}>Set reminder</button>
                <input aria-label="Appointment note" value={appt.note} onChange={(e) => setAppt({ ...appt, note: e.target.value })} placeholder="Note (optional)" maxLength={1000} className={`${fieldClass} sm:col-span-4`} />
              </form>
            )}
          </section>

          {/* Invoice */}
          <section className="space-y-2">
            <div className={sectionTitle}>Invoice</div>
            {deal.invoiceRequests.map((r) => (
              <div key={r.id} className="border border-zinc-800 rounded-lg px-3 py-2 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span><strong className="text-white">{r.planName}</strong>{r.discountPercent ? ` · ${r.discountPercent}% off` : ''}{r.amountInr != null ? ` · ${inr(r.amountInr)}` : ''}</span>
                  <span className={`px-2 py-0.5 rounded-full border text-[10px] uppercase font-mono ${statusClass(r.paymentLink?.status === 'paid' ? 'paid' : r.status)}`}>{r.paymentLink?.status === 'paid' ? 'paid' : r.status}</span>
                </div>
                <div className="text-[11px] text-zinc-500">Requested by {r.requestedByEmail} on {fmtDateTime(r.createdAt)}{r.decidedByEmail ? ` · ${r.status} by ${r.decidedByEmail}` : ''}{r.decisionNote ? ` · “${r.decisionNote}”` : ''}</div>
                {r.status === 'approved' && r.paymentLink && !r.paymentLink.shortUrl && (
                  <div className="text-[11px] text-amber-300">Test mode: no real payment link (payment keys are not set on this server).</div>
                )}
                {r.paymentLink?.shortUrl && (
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className="font-mono break-all text-zinc-300">{r.paymentLink.shortUrl}</span>
                    <button type="button" onClick={() => navigator.clipboard?.writeText(r.paymentLink!.shortUrl!).then(() => setNotice('Payment link copied.')).catch(() => {})} className="underline cursor-pointer">Copy</button>
                  </div>
                )}
                {r.status === 'pending' && canEdit && (
                  <button type="button" disabled={busy} onClick={() => run(() => api.post(`/api/v2/admin/crm/invoice-requests/${r.id}/cancel`, {}), 'Invoice request cancelled.')} className="text-[11px] underline text-zinc-400 hover:text-white cursor-pointer">Cancel request</button>
                )}
              </div>
            ))}
            {canEdit && !pending && (
              deal.userId ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    run(() => api.post(`/api/v2/admin/crm/deals/${deal.id}/invoice-requests`, { planKey: invoice.planKey, discountPercent: discount, note: invoice.note || undefined, idempotencyKey: invoice.key }), 'Invoice requested. An owner, admin or finance approves it; then a payment link goes to the customer.')
                      .then((ok) => ok && setInvoice({ planKey: invoice.planKey, discountPercent: '0', note: '', key: newRequestKey() }));
                  }}
                  className="grid grid-cols-1 sm:grid-cols-3 gap-2"
                >
                  <select aria-label="Plan" value={invoice.planKey} onChange={(e) => setInvoice({ ...invoice, planKey: e.target.value })} className={fieldClass}>
                    {plans.filter((p: any) => !p.customerUserId || p.customerUserId === deal.userId).map((p) => <option key={p.key} value={p.key}>{p.name} · {inr(p.priceInr)}</option>)}
                  </select>
                  <label className="flex items-center gap-2"><span className="text-zinc-400 shrink-0">Discount %</span><input aria-label="Discount percent" type="number" min={0} max={100} step={1} value={invoice.discountPercent} onChange={(e) => setInvoice({ ...invoice, discountPercent: e.target.value })} className={fieldClass} /></label>
                  <button type="submit" className={primaryBtn} disabled={busy}>Request invoice</button>
                  <input aria-label="Invoice note" value={invoice.note} onChange={(e) => setInvoice({ ...invoice, note: e.target.value })} placeholder="Note for the approver (optional)" maxLength={1000} className={`${fieldClass} sm:col-span-3`} />
                  {selectedPlan && (
                    <p className="sm:col-span-3 text-[11px] text-zinc-500">
                      The customer will pay about {inr(Math.max(1, Math.round(selectedPlan.priceInr * (1 - discount / 100))))} (the server computes the final price from the plan). Discounts above the approver’s limit are refused.
                    </p>
                  )}
                </form>
              ) : (
                <p className="text-[11px] text-zinc-500">Link the card to the customer’s account to request an invoice.</p>
              )
            )}
          </section>

          {/* Notes + timeline */}
          <section className="space-y-2">
            <div className={sectionTitle}>Notes & timeline</div>
            {canEdit && (
              <form onSubmit={(e) => { e.preventDefault(); if (!noteText.trim()) return; run(() => api.post(`/api/v2/admin/crm/deals/${deal.id}/notes`, { body: noteText }), 'Note added.').then((ok) => ok && setNoteText('')); }} className="space-y-2">
                <textarea aria-label="New note" value={noteText} onChange={(e) => setNoteText(e.target.value)} rows={2} maxLength={2000} placeholder="What happened? (call outcome, next step…)" className={fieldClass} />
                <div className="flex justify-end"><button type="submit" className={secondaryBtn} disabled={busy || !noteText.trim()}>Add note</button></div>
              </form>
            )}
            <ol className="space-y-2">
              {deal.activities.map((a) => (
                <li key={a.id} className="border-l-2 border-zinc-800 pl-3">
                  <div className="text-[11px] text-zinc-500">{fmtDateTime(a.createdAt)} · {a.staffEmail || 'automatic'}</div>
                  <div className="text-zinc-200 whitespace-pre-wrap break-words">
                    {a.type === 'stage' || (a.type === 'system' && a.toStage) ? <strong className="text-white">{a.fromStage ? `${stageLabel(a.fromStage)} → ` : ''}{stageLabel(a.toStage)}{a.body ? ': ' : ''}</strong> : null}
                    {a.body}
                  </div>
                </li>
              ))}
            </ol>
          </section>

          {canDelete && !deal.userId && (
            <section className="border-t border-zinc-800 pt-4 space-y-2">
              {!confirmDelete ? (
                <button type="button" onClick={() => setConfirmDelete(true)} className="inline-flex items-center gap-1 text-[11px] text-red-300 hover:text-red-200 underline cursor-pointer"><Trash2 className="h-3 w-3" /> Erase this prospect (data deletion request)</button>
              ) : (
                <div className="space-y-2">
                  <p className="text-[11px] text-red-200">Deletes the card, its timeline and the website lead it came from. This cannot be undone.</p>
                  <input aria-label="Reason for erasure" value={deleteReason} onChange={(e) => setDeleteReason(e.target.value)} placeholder="Reason (e.g. erasure request by email on 1 Dec)" maxLength={500} className={fieldClass} />
                  <div className="flex gap-2 justify-end">
                    <button type="button" onClick={() => setConfirmDelete(false)} className={secondaryBtn}>Keep</button>
                    <button
                      type="button"
                      disabled={busy || deleteReason.trim().length < 3}
                      className={dangerBtn}
                      onClick={async () => {
                        try {
                          setBusy(true);
                          await adminFetch(`/api/v2/admin/crm/deals/${deal.id}`, { method: 'DELETE', body: JSON.stringify({ reason: deleteReason.trim() }) });
                          onChanged();
                          onClose();
                        } catch (err: any) {
                          setError(err?.message || 'Could not delete');
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Erase
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </Dialog>
  );
};
