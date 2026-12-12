import React, { useCallback, useEffect, useState } from 'react';
import { Building2, ChevronLeft, ChevronRight, Download, FileText, Mail, Plus, Search } from 'lucide-react';
import { adminDownload, adminFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { fmtDate } from '../lib/format';
import { ErrorNote, SuccessNote } from '../components/Dialog';
import { ProformaEditor } from '../components/invoicing/ProformaEditor';
import { ProformaDetail } from '../components/invoicing/ProformaDetail';
import { SellerDialog } from '../components/invoicing/SellerDialog';
import { FormOptions, Proforma, ProformaStatus, STATUS_CLASS, STATUS_LABEL, TaxInvoiceRow, invoiceEmailLabel, rupees } from '../lib/invoicing';

const MAIL_CLASS = { ok: 'bg-green-50 text-green-800 border-green-200', wait: 'bg-amber-50 text-amber-900 border-amber-200', bad: 'bg-red-50 text-red-800 border-red-200', none: 'bg-zinc-50 text-zinc-600 border-zinc-200' } as const;

const FILTERS: [string, string][] = [['all', 'All'], ['draft', 'Drafts'], ['sent', 'Awaiting payment'], ['paid', 'Paid'], ['expired', 'Link expired'], ['cancelled', 'Cancelled']];

/**
 * Invoices (docs/INVOICING.md): proforma invoices with a Razorpay link, and every GST tax invoice
 * (website purchases and paid proformas). Payment status comes from Razorpay, never from a button,
 * except an offline payment recorded by owner/admin/finance.
 */
export const InvoicesPage: React.FC = () => {
  const { hasPermission } = useAuth();
  const canCreate = hasPermission('invoices:create');
  const [tab, setTab] = useState<'proformas' | 'tax'>('proformas');
  const [status, setStatus] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ total: number; pageSize: number; rows: Proforma[]; byStatus: { status: string; count: number; totalPaise: number }[] } | null>(null);
  const [tax, setTax] = useState<{ total: number; pageSize: number; rows: TaxInvoiceRow[] } | null>(null);
  const [options, setOptions] = useState<FormOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editDraft, setEditDraft] = useState<Proforma | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [sellerOpen, setSellerOpen] = useState(false);

  useEffect(() => { const t = setTimeout(() => { setQ(searchInput.trim()); setPage(1); }, 300); return () => clearTimeout(t); }, [searchInput]);

  const loadOptions = useCallback(() => {
    adminFetch<{ data: FormOptions }>('/api/v2/admin/invoicing/form-options').then((r) => setOptions(r.data && r.data.seller && Array.isArray(r.data.plans) ? r.data : null)).catch(() => undefined);
  }, []);
  useEffect(() => { loadOptions(); }, [loadOptions]);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const qs = new URLSearchParams({ page: String(page), ...(q ? { q } : {}) });
      if (tab === 'proformas') {
        qs.set('status', status);
        const r = await adminFetch<{ data: any }>(`/api/v2/admin/invoicing/proformas?${qs.toString()}`);
        setData(r.data && Array.isArray(r.data.rows) ? r.data : { total: 0, pageSize: 25, rows: [], byStatus: [] });
      } else {
        const r = await adminFetch<{ data: any }>(`/api/v2/admin/invoicing/tax-invoices?${qs.toString()}`);
        setTax(r.data && Array.isArray(r.data.rows) ? r.data : { total: 0, pageSize: 25, rows: [] });
      }
    } catch (err: any) {
      setError(err.message || 'Could not load invoices.');
    } finally {
      setLoading(false);
    }
  }, [tab, status, q, page]);
  useEffect(() => { load(); }, [load]);

  const download = async (row: TaxInvoiceRow) => {
    try { await adminDownload(`/api/v2/admin/invoicing/tax-invoices/${row.id}/pdf?download=1`, `${row.invoiceNumber}.pdf`); }
    catch (err: any) { setError(err.message || 'Could not make the PDF.'); }
  };

  const [mailing, setMailing] = useState<string | null>(null);
  const resend = async (row: TaxInvoiceRow) => {
    if (!window.confirm(`Email invoice ${row.invoiceNumber} to ${row.buyerEmail}?`)) return;
    setMailing(row.id); setError(null); setNotice(null);
    try {
      await adminFetch(`/api/v2/admin/invoicing/tax-invoices/${row.id}/email`, { method: 'POST', body: JSON.stringify({}) });
      setNotice(`Invoice ${row.invoiceNumber} emailed to ${row.buyerEmail}.`);
    } catch (err: any) {
      setError(err.message || 'Could not email the invoice.');
    } finally {
      setMailing(null);
      load();
    }
  };

  const countOf =(s: string) => (s === 'all' ? data?.byStatus.reduce((a, b) => a + b.count, 0) : data?.byStatus.find((b) => b.status === s)?.count) || 0;
  const awaiting = data?.byStatus.find((b) => b.status === 'sent');
  const pageCount = (n?: number, size?: number) => Math.max(1, Math.ceil((n || 0) / (size || 25)));
  const pages = tab === 'proformas' ? pageCount(data?.total, data?.pageSize) : pageCount(tax?.total, tax?.pageSize);

  return (
    <div className="space-y-6 min-w-0">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-black flex items-center gap-2"><FileText className="h-5 w-5" /><span>Invoices</span></h1>
          <p className="text-xs text-zinc-600 mt-1">Proforma invoices with a payment link, and the invoice issued for every payment.{options ? (options.seller.gstRegistered ? ' Amounts include 18% GST.' : ' Not GST-registered: no GST is charged.') : ''}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setSellerOpen(true)} className="px-3 py-2 bg-zinc-100 hover:bg-zinc-200 border border-zinc-200 rounded-xl text-xs text-black flex items-center gap-1.5 cursor-pointer"><Building2 className="h-3.5 w-3.5" />Seller details</button>
          {canCreate && <button type="button" onClick={() => { setEditDraft(null); setEditorOpen(true); }} className="px-3 py-2 bg-black hover:bg-zinc-800 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer"><Plus className="h-3.5 w-3.5" />New proforma</button>}
        </div>
      </div>

      {options && !options.seller.complete && (
        <div role="status" className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <span>Add your company's legal name and address in Seller details: they are printed on every invoice.</span>
          <button type="button" onClick={() => setSellerOpen(true)} className="underline font-semibold cursor-pointer self-start sm:self-auto">Open seller details</button>
        </div>
      )}
      {options && !options.seller.gstRegistered && (
        <div role="note" className="p-3 rounded-xl bg-zinc-50 border border-zinc-200 text-zinc-700 text-xs">
          GST: not registered, so invoices carry no GST. When you register, add the GSTIN in Seller details: new proformas then add 18% GST and paid ones get a GST tax invoice.
        </div>
      )}

      <SuccessNote message={notice} />
      <ErrorNote message={error} />

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Invoice type">
        {([['proformas', 'Proforma invoices'], ['tax', 'Issued invoices']] as const).map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => { setTab(k); setPage(1); }}
            className={`px-3 py-1.5 rounded-lg text-xs border cursor-pointer ${tab === k ? 'bg-black text-white border-black font-semibold' : 'bg-white text-zinc-700 border-zinc-200 hover:border-zinc-400'}`}>{label}</button>
        ))}
      </div>

      <div className="bg-zinc-50 border border-zinc-200 rounded-2xl p-4 space-y-3">
        {tab === 'proformas' && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Status">
            {FILTERS.map(([k, label]) => (
              <button key={k} type="button" aria-pressed={status === k} onClick={() => { setStatus(k); setPage(1); }}
                className={`px-3 py-1.5 rounded-lg text-xs border cursor-pointer ${status === k ? 'bg-black text-white border-black font-semibold' : 'bg-white text-zinc-700 border-zinc-200 hover:border-zinc-400'}`}>
                {label} <span className="opacity-70">{countOf(k)}</span>
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <label className="relative w-full sm:max-w-sm">
            <span className="sr-only">Search invoices</span>
            <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Number, buyer, company or email" maxLength={100} className="w-full pl-8 pr-3 py-2 bg-white border border-zinc-200 rounded-xl text-xs text-black placeholder-zinc-500 focus:outline-none focus:border-zinc-500" />
          </label>
          {tab === 'proformas' && awaiting && awaiting.count > 0 && <p className="text-xs text-zinc-700">Awaiting payment: <strong>{awaiting.count}</strong> · {rupees(awaiting.totalPaise)}</p>}
        </div>
      </div>

      <div className="bg-white border border-zinc-200 rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          {tab === 'proformas' ? (
            <table className="w-full min-w-[720px] text-xs">
              <thead><tr className="text-left text-[11px] uppercase font-mono text-zinc-500 border-b border-zinc-200 bg-zinc-50">
                <th className="p-3">Number</th><th className="p-3">Buyer</th><th className="p-3 text-right">Total</th><th className="p-3">Status</th><th className="p-3">Created</th><th className="p-3">Due / paid</th>
              </tr></thead>
              <tbody>
                {(data?.rows || []).map((r) => (
                  <tr key={r.id} onClick={() => setDetailId(r.id)} className="border-b border-zinc-100 last:border-0 hover:bg-zinc-50 cursor-pointer">
                    <td className="p-3 font-mono font-semibold"><button type="button" className="underline-offset-2 hover:underline cursor-pointer" onClick={(e) => { e.stopPropagation(); setDetailId(r.id); }}>{r.number}</button></td>
                    <td className="p-3 min-w-0"><span className="font-semibold text-black block truncate max-w-[220px]">{r.buyerCompany || r.buyerName}</span><span className="text-zinc-500 block truncate max-w-[220px]">{r.buyerEmail}{r.userId ? '' : ' · lead'}</span></td>
                    <td className="p-3 text-right font-mono">{rupees(r.totalPaise)}</td>
                    <td className="p-3"><span className={`px-2 py-0.5 rounded-lg border text-[11px] font-semibold whitespace-nowrap ${STATUS_CLASS[r.status as ProformaStatus]}`}>{STATUS_LABEL[r.status as ProformaStatus] || r.status}</span>{r.taxInvoice && <span className="block text-[11px] text-zinc-500 mt-1">{r.taxInvoice.invoiceNumber}</span>}</td>
                    <td className="p-3 whitespace-nowrap">{fmtDate(r.createdAt)}</td>
                    <td className="p-3 whitespace-nowrap">{r.status === 'paid' ? `Paid ${r.paidAt ? fmtDate(r.paidAt) : ''}` : r.dueDate ? `Due ${fmtDate(r.dueDate)}` : '—'}</td>
                  </tr>
                ))}
                {!loading && data && data.rows.length === 0 && <tr><td colSpan={6} className="p-6 text-center text-zinc-600">{q || status !== 'all' ? 'No proformas match this filter.' : canCreate ? 'No proformas yet. Make one with "New proforma".' : 'No proformas yet.'}</td></tr>}
              </tbody>
            </table>
          ) : (
            <table className="w-full min-w-[900px] text-xs">
              <thead><tr className="text-left text-[11px] uppercase font-mono text-zinc-500 border-b border-zinc-200 bg-zinc-50">
                <th className="p-3">Number</th><th className="p-3">Buyer</th><th className="p-3 text-right">Amount</th><th className="p-3 text-right">GST</th><th className="p-3">Type</th><th className="p-3">Date</th><th className="p-3">Emailed</th><th className="p-3"><span className="sr-only">Actions</span></th>
              </tr></thead>
              <tbody>
                {(tax?.rows || []).map((r) => {
                  const mail = invoiceEmailLabel(r);
                  return (
                  <tr key={r.id} className="border-b border-zinc-100 last:border-0">
                    <td className="p-3 font-mono font-semibold">{r.invoiceNumber}</td>
                    <td className="p-3"><span className="font-semibold text-black block truncate max-w-[220px]">{r.buyerCompany || r.buyerName}</span><span className="text-zinc-500 block truncate max-w-[220px]">{r.buyerGstin ? `GSTIN ${r.buyerGstin}` : r.buyerEmail}</span></td>
                    <td className="p-3 text-right font-mono">{rupees(Math.round(r.amountInr * 100))}</td>
                    <td className="p-3 text-right font-mono">{r.sellerGstin ? rupees(Math.round(r.gstAmountInr * 100)) : '—'}</td>
                    <td className="p-3">{r.sellerGstin ? 'Tax invoice' : 'Invoice (no GST)'}{r.status === 'refunded' ? ' · refunded' : ''}<span className="block text-[11px] text-zinc-500">{r.proforma ? `From ${r.proforma.number}` : r.planKey === 'phone_number' ? 'Website · phone number' : r.planName ? `Website · ${r.planName} plan` : 'Website purchase'}</span></td>
                    <td className="p-3 whitespace-nowrap">{fmtDate(r.createdAt)}</td>
                    <td className="p-3" data-testid={`email-status-${r.invoiceNumber}`}>
                      <span className={`px-2 py-0.5 rounded-lg border text-[11px] font-semibold whitespace-nowrap ${MAIL_CLASS[mail.tone]}`}>{mail.label}</span>
                      {r.emailedAt && <span className="block text-[11px] text-zinc-500 mt-1 whitespace-nowrap">{fmtDate(r.emailedAt)}</span>}
                      {!r.emailedAt && r.emailError && <span className="block text-[11px] text-red-700 mt-1 max-w-[200px]">{r.emailError}</span>}
                    </td>
                    <td className="p-3"><div className="flex gap-1.5">
                      <button type="button" onClick={() => download(r)} aria-label={`Download ${r.invoiceNumber}`} className="px-2.5 py-1.5 bg-zinc-100 hover:bg-zinc-200 border border-zinc-200 rounded-lg cursor-pointer flex items-center gap-1"><Download className="h-3.5 w-3.5" />PDF</button>
                      {canCreate && <button type="button" disabled={mailing === r.id} onClick={() => resend(r)} aria-label={`Email ${r.invoiceNumber} to the buyer`} className="px-2.5 py-1.5 bg-zinc-100 hover:bg-zinc-200 border border-zinc-200 rounded-lg cursor-pointer flex items-center gap-1 whitespace-nowrap disabled:opacity-50"><Mail className="h-3.5 w-3.5" />{mailing === r.id ? 'Sending…' : r.emailedAt ? 'Resend' : 'Email'}</button>}
                    </div></td>
                  </tr>
                  );
                })}
                {!loading && tax && tax.rows.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-zinc-600">{q ? 'No invoices match this search.' : 'No invoices issued yet.'}</td></tr>}
              </tbody>
            </table>
          )}
          {loading && <p className="p-4 text-xs text-zinc-600">Loading…</p>}
        </div>
        {pages > 1 && (
          <div className="flex items-center justify-between p-3 border-t border-zinc-200 text-xs">
            <span className="text-zinc-600">Page {page} of {pages}</span>
            <div className="flex gap-2">
              <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page" className="p-1.5 border border-zinc-200 rounded-lg disabled:opacity-40 cursor-pointer"><ChevronLeft className="h-3.5 w-3.5" /></button>
              <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label="Next page" className="p-1.5 border border-zinc-200 rounded-lg disabled:opacity-40 cursor-pointer"><ChevronRight className="h-3.5 w-3.5" /></button>
            </div>
          </div>
        )}
      </div>

      <ProformaEditor
        open={editorOpen}
        draft={editDraft}
        onClose={() => setEditorOpen(false)}
        onSaved={(pf) => { setEditorOpen(false); setNotice(`Draft ${pf.number} saved. Open it to send it.`); setTab('proformas'); load(); setDetailId(pf.id); }}
      />
      <ProformaDetail proformaId={detailId} onClose={() => setDetailId(null)} onChanged={load} onEdit={(pf) => { setDetailId(null); setEditDraft(pf); setEditorOpen(true); }} />
      <SellerDialog open={sellerOpen} onClose={() => setSellerOpen(false)} onSaved={() => loadOptions()} states={options?.states || []} />
    </div>
  );
};
