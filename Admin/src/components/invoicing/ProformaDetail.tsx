import React, { useEffect, useState } from 'react';
import { Copy, Download, Eye, Link2, Mail, Pencil, Receipt, Search, XCircle } from 'lucide-react';
import { adminDownload, adminFetch, adminOpenFile } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { fmtDate, fmtDateTime } from '../../lib/format';
import { Dialog, ErrorNote, ReasonField, SuccessNote, dangerBtn, fieldClass, labelClass, primaryBtn, reasonOk, secondaryBtn } from '../Dialog';
import { METHOD_LABEL, Proforma, STATUS_CLASS, STATUS_LABEL, rupees } from '../../lib/invoicing';

type Panel = null | 'send' | 'pay' | 'cancel' | 'attach';

interface Props {
  proformaId: string | null;
  onClose: () => void;
  onChanged: () => void;
  onEdit: (pf: Proforma) => void;
}

const OPEN = ['draft', 'sent', 'expired'];
const today = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

export const ProformaDetail: React.FC<Props> = ({ proformaId, onClose, onChanged, onEdit }) => {
  const { hasPermission } = useAuth();
  const canCreate = hasPermission('invoices:create');
  const canRecord = hasPermission('invoices:record_payment');
  const [pf, setPf] = useState<Proforma | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sendForm, setSendForm] = useState({ email: '', expiresInDays: '7' });
  const [payForm, setPayForm] = useState({ method: 'bank_transfer', reference: '', paidOn: today(), amountInr: '', note: '' });
  const [reason, setReason] = useState('');
  const [search, setSearch] = useState('');
  const [hits, setHits] = useState<{ id: string; email: string; fullName: string | null }[]>([]);
  const [attachTo, setAttachTo] = useState<{ id: string; email: string } | null>(null);

  const load = async (id: string) => {
    try {
      const r = await adminFetch<{ data: Proforma }>(`/api/v2/admin/invoicing/proformas/${id}`);
      setPf(r.data);
    } catch (err: any) {
      setError(err.message || 'Could not load the proforma.');
    }
  };

  useEffect(() => {
    setPf(null); setPanel(null); setError(null); setNotice(null);
    if (proformaId) load(proformaId);
  }, [proformaId]);

  useEffect(() => {
    if (panel !== 'attach' || attachTo || search.trim().length < 2) { setHits([]); return; }
    const t = setTimeout(() => {
      adminFetch<{ data: any[] }>(`/api/v2/admin/invoicing/customers?q=${encodeURIComponent(search.trim())}`).then((r) => setHits(r.data)).catch(() => setHits([]));
    }, 300);
    return () => clearTimeout(t);
  }, [search, panel, attachTo]);

  const open = (p: Panel) => {
    setPanel(p); setError(null); setNotice(null); setReason(''); setSearch(''); setAttachTo(null);
    if (pf && p === 'send') setSendForm({ email: pf.sentTo || pf.buyerEmail, expiresInDays: '7' });
    if (pf && p === 'pay') setPayForm({ method: 'bank_transfer', reference: '', paidOn: today(), amountInr: String(pf.totalPaise / 100), note: '' });
  };

  const run = async (fn: () => Promise<string>) => {
    if (!pf) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const msg = await fn();
      setPanel(null);
      setNotice(msg);
      await load(pf.id);
      onChanged();
    } catch (err: any) {
      setError(err.message || 'That did not work. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const send = () => run(async () => {
    const r = await adminFetch<{ data: { emailed: boolean; emailError?: string; testMode: boolean } }>(`/api/v2/admin/invoicing/proformas/${pf!.id}/send`, {
      method: 'POST', body: JSON.stringify({ email: sendForm.email.trim(), expiresInDays: Number(sendForm.expiresInDays) }),
    });
    const test = r.data.testMode ? ' (test mode: no real Razorpay link)' : '';
    return r.data.emailed ? `Sent to ${sendForm.email.trim()} with the PDF and the payment link${test}.` : `Payment link ready${test}, but the email was not sent: ${r.data.emailError || 'unknown reason'}`;
  });

  const recordPayment = () => run(async () => {
    await adminFetch(`/api/v2/admin/invoicing/proformas/${pf!.id}/record-payment`, {
      method: 'POST', body: JSON.stringify({ ...payForm, amountInr: Number(payForm.amountInr), reference: payForm.reference.trim() }),
    });
    return `Payment recorded. The ${pf!.gstMode === 'none' ? 'invoice' : 'tax invoice'} was issued and emailed to the buyer.`;
  });

  const cancel = () => run(async () => {
    await adminFetch(`/api/v2/admin/invoicing/proformas/${pf!.id}/cancel`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) });
    return 'Proforma cancelled. Its payment link no longer works.';
  });

  const attach = () => run(async () => {
    await adminFetch(`/api/v2/admin/invoicing/proformas/${pf!.id}/attach-account`, { method: 'POST', body: JSON.stringify({ customerUserId: attachTo!.id, reason: reason.trim() }) });
    return `Linked to ${attachTo!.email}.${pf!.fulfilment === 'pending_account' ? ' The plan minutes were credited.' : ''}`;
  });

  const pdf = async (kind: 'view' | 'download', tax = false) => {
    if (!pf) return;
    setError(null);
    try {
      const path = tax && pf.taxInvoice ? `/api/v2/admin/invoicing/tax-invoices/${pf.taxInvoice.id}/pdf` : `/api/v2/admin/invoicing/proformas/${pf.id}/pdf`;
      const name = tax && pf.taxInvoice ? pf.taxInvoice.invoiceNumber : pf.number;
      if (kind === 'view') await adminOpenFile(path);
      else await adminDownload(`${path}?download=1`, `${name}.pdf`);
    } catch (err: any) {
      setError(err.message || 'Could not make the PDF.');
    }
  };

  const copyLink = async () => {
    if (!pf?.payUrl) return;
    try { await navigator.clipboard.writeText(pf.payUrl); setNotice('Payment link copied.'); } catch { setError('Copy failed: select the link and copy it.'); }
  };

  return (
    <Dialog open={Boolean(proformaId)} onClose={onClose} wide title={pf ? `Proforma ${pf.number}` : 'Proforma'} description={pf ? `${pf.buyerCompany || pf.buyerName} · ${pf.buyerEmail}` : undefined}>
      <SuccessNote message={notice} />
      <ErrorNote message={error} />
      {!pf ? (
        <p className="text-xs text-zinc-600">Loading…</p>
      ) : (
        <div className="space-y-4 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`px-2 py-0.5 rounded-lg border text-[11px] font-semibold ${STATUS_CLASS[pf.status]}`}>{STATUS_LABEL[pf.status]}</span>
            <span className="text-zinc-600">Created {fmtDateTime(pf.createdAt)} by {pf.createdByEmail}</span>
            {pf.crmInvoiceRequestId && <span className="text-zinc-600">· from a CRM invoice request</span>}
          </div>

          {pf.status === 'paid' && (
            <div className="p-3 rounded-xl bg-emerald-50/50 border border-emerald-200 space-y-1">
              <p className="text-emerald-900 font-semibold">Paid {pf.paidAt ? fmtDate(pf.paidAt) : ''} · {METHOD_LABEL[pf.paymentMethod || ''] || pf.paymentMethod}{pf.paymentReference ? ` · ${pf.paymentReference.replace(/^[a-z_]+:/, '')}` : ''}</p>
              {pf.taxInvoice && <p className="text-emerald-900">{pf.taxInvoice.sellerGstin ? 'Tax invoice' : 'Invoice'} {pf.taxInvoice.invoiceNumber} issued{pf.taxInvoice.sellerGstin ? '' : ' without GST (not registered)'}.</p>}
              {pf.fulfilment === 'pending_account' && <p className="text-amber-800">The plan minutes wait for an account: link this proforma to the customer once they sign up.</p>}
              {pf.fulfilment === 'needs_review' && <p className="text-amber-800">The plan on this proforma was switched off before it was paid, so its minutes were not added. Grant them by hand (Customers → this customer → Grant minutes).</p>}
            </div>
          )}
          {pf.status === 'cancelled' && <p className="text-zinc-600">Cancelled {pf.cancelledAt ? fmtDateTime(pf.cancelledAt) : ''}: {pf.cancelReason}</p>}

          <div className="overflow-x-auto border border-zinc-200 rounded-xl bg-white">
            <table className="w-full min-w-[480px]">
              <thead><tr className="text-left text-[11px] uppercase font-mono text-zinc-500 border-b border-zinc-200"><th className="p-2">Item</th><th className="p-2 text-right">Qty</th><th className="p-2 text-right">Rate</th><th className="p-2 text-right">Amount</th></tr></thead>
              <tbody>
                {pf.lines.map((l, i) => (
                  <tr key={i} className="border-b border-zinc-100 last:border-0">
                    <td className="p-2"><span className="font-semibold text-black">{l.description}</span>{l.minutes ? <span className="text-zinc-600"> · {l.minutes.toLocaleString('en-IN')} min</span> : null}{l.discountPercent ? <span className="text-zinc-600"> · {l.discountPercent}% off</span> : null}<span className="block text-[11px] text-zinc-500">SAC {l.sac}</span></td>
                    <td className="p-2 text-right">{l.quantity}</td>
                    <td className="p-2 text-right font-mono">{rupees(l.unitPaise)}</td>
                    <td className="p-2 text-right font-mono">{rupees(l.amountPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <dl className="grid grid-cols-2 gap-y-1 max-w-xs ml-auto">
            {pf.gstMode === 'none'
              ? (<><dt className="text-zinc-600">GST</dt><dd className="text-right">Not charged</dd></>)
              : (<><dt className="text-zinc-600">Taxable value</dt><dd className="text-right font-mono">{rupees(pf.taxablePaise)}</dd></>)}
            {pf.gstMode === 'none' ? null : pf.gstMode === 'intra'
              ? (<><dt className="text-zinc-600">CGST + SGST</dt><dd className="text-right font-mono">{rupees(pf.cgstPaise + pf.sgstPaise)}</dd></>)
              : (<><dt className="text-zinc-600">IGST</dt><dd className="text-right font-mono">{rupees(pf.igstPaise)}</dd></>)}
            <dt className="font-bold text-black">Total</dt><dd className="text-right font-mono font-bold text-black">{rupees(pf.totalPaise)}</dd>
          </dl>

          {pf.payUrl && pf.status === 'sent' && (
            <div className="flex flex-wrap items-center gap-2 p-3 bg-white border border-zinc-200 rounded-xl">
              <Link2 className="h-3.5 w-3.5 text-zinc-500" />
              <a href={pf.payUrl} target="_blank" rel="noreferrer" className="text-blue-700 underline break-all">{pf.payUrl}</a>
              <span className="text-zinc-500">valid until {pf.linkExpiresAt ? fmtDate(pf.linkExpiresAt) : '—'}</span>
              <button type="button" className={secondaryBtn} onClick={copyLink}><Copy className="h-3.5 w-3.5 inline mr-1" />Copy</button>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <button type="button" className={secondaryBtn} onClick={() => pdf('view')}><Eye className="h-3.5 w-3.5 inline mr-1" />View PDF</button>
            <button type="button" className={secondaryBtn} onClick={() => pdf('download')}><Download className="h-3.5 w-3.5 inline mr-1" />Download PDF</button>
            {pf.taxInvoice && <button type="button" className={secondaryBtn} onClick={() => pdf('download', true)}><Receipt className="h-3.5 w-3.5 inline mr-1" />{pf.taxInvoice.sellerGstin ? 'Tax invoice PDF' : 'Invoice PDF'}</button>}
            {canCreate && pf.status === 'draft' && !pf.crmInvoiceRequestId && <button type="button" className={secondaryBtn} onClick={() => onEdit(pf)}><Pencil className="h-3.5 w-3.5 inline mr-1" />Edit</button>}
            {canCreate && OPEN.includes(pf.status) && <button type="button" className={primaryBtn} onClick={() => open('send')}><Mail className="h-3.5 w-3.5 inline mr-1" />{pf.status === 'sent' ? 'Send again' : pf.status === 'expired' ? 'Send with a new link' : 'Send'}</button>}
            {canRecord && OPEN.includes(pf.status) && <button type="button" className={secondaryBtn} onClick={() => open('pay')}>Record offline payment</button>}
            {canRecord && !pf.userId && pf.status !== 'cancelled' && <button type="button" className={secondaryBtn} onClick={() => open('attach')}>Link to an account</button>}
            {canCreate && OPEN.includes(pf.status) && <button type="button" className={secondaryBtn} onClick={() => open('cancel')}><XCircle className="h-3.5 w-3.5 inline mr-1" />Cancel</button>}
          </div>

          {panel === 'send' && (
            <div className="p-3 border border-zinc-200 rounded-xl bg-white space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_140px] gap-2">
                <div><label className={labelClass} htmlFor="send-email">Email to</label><input id="send-email" type="email" value={sendForm.email} onChange={(e) => setSendForm({ ...sendForm, email: e.target.value })} className={fieldClass} /></div>
                <div><label className={labelClass} htmlFor="send-days">Link valid (days)</label><input id="send-days" inputMode="numeric" value={sendForm.expiresInDays} disabled={pf.status === 'sent'} onChange={(e) => setSendForm({ ...sendForm, expiresInDays: e.target.value.replace(/\D/g, '') })} className={fieldClass} /></div>
              </div>
              <p className="text-zinc-600">{pf.status === 'sent' ? 'Emails the PDF again with the same payment link.' : `Creates a Razorpay link for exactly ${rupees(pf.totalPaise)} and emails it with the PDF.`}</p>
              <div className="flex justify-end gap-2"><button type="button" className={secondaryBtn} onClick={() => setPanel(null)}>Back</button><button type="button" className={primaryBtn} disabled={busy} onClick={send}>{busy ? 'Sending…' : 'Send now'}</button></div>
            </div>
          )}

          {panel === 'pay' && (
            <div className="p-3 border border-zinc-200 rounded-xl bg-white space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div><label className={labelClass} htmlFor="pay-method">Paid by</label>
                  <select id="pay-method" value={payForm.method} onChange={(e) => setPayForm({ ...payForm, method: e.target.value })} className={fieldClass}>
                    <option value="bank_transfer">Bank transfer (NEFT/RTGS/IMPS)</option><option value="upi">UPI</option><option value="cheque">Cheque</option><option value="cash">Cash</option>
                  </select></div>
                <div><label className={labelClass} htmlFor="pay-ref">Reference (UTR / cheque no.)</label><input id="pay-ref" value={payForm.reference} onChange={(e) => setPayForm({ ...payForm, reference: e.target.value })} maxLength={100} className={`${fieldClass} font-mono`} /></div>
                <div><label className={labelClass} htmlFor="pay-date">Received on</label><input id="pay-date" type="date" value={payForm.paidOn} max={today()} onChange={(e) => setPayForm({ ...payForm, paidOn: e.target.value })} className={fieldClass} /></div>
                <div><label className={labelClass} htmlFor="pay-amount">Amount received (₹)</label><input id="pay-amount" inputMode="decimal" value={payForm.amountInr} onChange={(e) => setPayForm({ ...payForm, amountInr: e.target.value })} className={`${fieldClass} font-mono`} /></div>
              </div>
              <div><label className={labelClass} htmlFor="pay-note">Note (saved in the audit log)</label><input id="pay-note" value={payForm.note} onChange={(e) => setPayForm({ ...payForm, note: e.target.value })} maxLength={500} className={fieldClass} /></div>
              <p className="text-zinc-600">Check the money is in the bank account first. The amount must equal the total. The online link is cancelled and the {pf.gstMode === 'none' ? 'invoice' : 'tax invoice'} is issued and emailed.</p>
              <div className="flex justify-end gap-2"><button type="button" className={secondaryBtn} onClick={() => setPanel(null)}>Back</button><button type="button" className={primaryBtn} disabled={busy || payForm.reference.trim().length < 3 || !payForm.amountInr} onClick={recordPayment}>{busy ? 'Saving…' : 'Record payment'}</button></div>
            </div>
          )}

          {panel === 'cancel' && (
            <div className="p-3 border border-zinc-200 rounded-xl bg-white space-y-3">
              <ReasonField value={reason} onChange={setReason} placeholder="Why is this proforma cancelled?" />
              <div className="flex justify-end gap-2"><button type="button" className={secondaryBtn} onClick={() => setPanel(null)}>Back</button><button type="button" className={dangerBtn} disabled={busy || !reasonOk(reason)} onClick={cancel}>{busy ? 'Cancelling…' : 'Cancel proforma'}</button></div>
            </div>
          )}

          {panel === 'attach' && (
            <div className="p-3 border border-zinc-200 rounded-xl bg-white space-y-3">
              {attachTo ? (
                <p className="text-black">Link to <strong>{attachTo.email}</strong> <button type="button" className="underline text-zinc-600 cursor-pointer" onClick={() => setAttachTo(null)}>change</button></p>
              ) : (
                <div className="relative">
                  <label className="relative block"><span className="sr-only">Search customers</span><Search className="h-3.5 w-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search the customer's account" className={`${fieldClass} pl-8`} /></label>
                  {hits.length > 0 && <ul className="absolute z-10 mt-1 w-full bg-white border border-zinc-200 rounded-xl shadow-lg max-h-48 overflow-y-auto">{hits.map((h) => <li key={h.id}><button type="button" onClick={() => setAttachTo({ id: h.id, email: h.email })} className="w-full text-left px-3 py-2 hover:bg-zinc-50 cursor-pointer">{h.fullName || '(no name)'} · {h.email}</button></li>)}</ul>}
                </div>
              )}
              <ReasonField value={reason} onChange={setReason} placeholder="e.g. The lead signed up with this email" />
              <div className="flex justify-end gap-2"><button type="button" className={secondaryBtn} onClick={() => setPanel(null)}>Back</button><button type="button" className={primaryBtn} disabled={busy || !attachTo || !reasonOk(reason)} onClick={attach}>{busy ? 'Linking…' : 'Link account'}</button></div>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
};
