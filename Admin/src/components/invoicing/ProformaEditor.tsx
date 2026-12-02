import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Search, Trash2 } from 'lucide-react';
import { adminFetch } from '../../lib/api';
import { Dialog, ErrorNote, fieldClass, labelClass, primaryBtn, secondaryBtn } from '../Dialog';
import { FormOptions, Proforma, rupees } from '../../lib/invoicing';

type LineForm =
  | { kind: 'plan'; planKey: string; discountPercent: string }
  | { kind: 'custom'; description: string; sac: string; quantity: string; unitInr: string };

interface CustomerHit { id: string; email: string; fullName: string | null; contactNumber: string | null; companyGstin: string | null; accountStatus: string }

interface Props {
  open: boolean;
  onClose: () => void;
  onSaved: (pf: Proforma) => void;
  /** Edit an existing draft. */
  draft?: Proforma | null;
}

const GSTIN_SHAPE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** New proforma / edit a draft. Prices come from the server; the preview shows its exact totals. */
export const ProformaEditor: React.FC<Props> = ({ open, onClose, onSaved, draft }) => {
  const [mode, setMode] = useState<'customer' | 'lead'>('customer');
  const [customer, setCustomer] = useState<CustomerHit | null>(null);
  const [search, setSearch] = useState('');
  const [hits, setHits] = useState<CustomerHit[]>([]);
  const [buyer, setBuyer] = useState({ name: '', company: '', email: '', phone: '', gstin: '', address: '', stateCode: '' });
  const [lines, setLines] = useState<LineForm[]>([{ kind: 'plan', planKey: '', discountPercent: '' }]);
  const [dueInDays, setDueInDays] = useState('7');
  const [notes, setNotes] = useState('');
  const [options, setOptions] = useState<FormOptions | null>(null);
  const [preview, setPreview] = useState<any>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const previewSeq = useRef(0);

  // Reset when opened (fresh form, or the draft's values).
  useEffect(() => {
    if (!open) return;
    setError(null); setPreview(null); setPreviewError(null); setSearch(''); setHits([]);
    if (draft) {
      setMode(draft.userId ? 'customer' : 'lead');
      setCustomer(draft.userId ? { id: draft.userId, email: draft.buyerEmail, fullName: draft.buyerName, contactNumber: draft.buyerPhone, companyGstin: draft.buyerGstin, accountStatus: 'active' } : null);
      setBuyer({ name: draft.buyerName, company: draft.buyerCompany || '', email: draft.buyerEmail, phone: draft.buyerPhone || '', gstin: draft.buyerGstin || '', address: draft.buyerAddress || '', stateCode: draft.buyerStateCode });
      setLines(draft.lines.map((l) => l.kind === 'plan'
        ? { kind: 'plan', planKey: l.planKey || '', discountPercent: l.discountPercent ? String(l.discountPercent) : '' }
        : { kind: 'custom', description: l.description, sac: l.sac, quantity: String(l.quantity), unitInr: String(l.unitPaise / 100) }));
      setNotes(draft.notes || '');
      setDueInDays('7');
    } else {
      setMode('customer'); setCustomer(null);
      setBuyer({ name: '', company: '', email: '', phone: '', gstin: '', address: '', stateCode: '' });
      setLines([{ kind: 'plan', planKey: '', discountPercent: '' }]);
      setNotes(''); setDueInDays('7');
    }
  }, [open, draft]);

  // Plans for the chosen customer (their own custom plans included).
  useEffect(() => {
    if (!open) return;
    const qs = customer ? `?customerId=${encodeURIComponent(customer.id)}` : '';
    adminFetch<{ data: FormOptions }>(`/api/v2/admin/invoicing/form-options${qs}`)
      .then((r) => setOptions(r.data && r.data.seller && Array.isArray(r.data.plans) ? r.data : null))
      .catch((err) => setError(err.message || 'Could not load plans.'));
  }, [open, customer]);

  // Customer search (debounced).
  useEffect(() => {
    if (!open || mode !== 'customer' || customer || search.trim().length < 2) { setHits([]); return; }
    const t = setTimeout(() => {
      adminFetch<{ data: CustomerHit[] }>(`/api/v2/admin/invoicing/customers?q=${encodeURIComponent(search.trim())}`)
        .then((r) => setHits(r.data))
        .catch(() => setHits([]));
    }, 300);
    return () => clearTimeout(t);
  }, [search, mode, customer, open]);

  const gstinState = GSTIN_SHAPE.test(buyer.gstin.trim().toUpperCase()) ? buyer.gstin.trim().slice(0, 2) : '';

  const body = useMemo(() => ({
    customerUserId: mode === 'customer' ? customer?.id : undefined,
    buyer: {
      name: buyer.name, company: buyer.company, email: buyer.email, phone: buyer.phone,
      gstin: buyer.gstin.trim() ? buyer.gstin.trim().toUpperCase() : null, address: buyer.address, stateCode: gstinState || buyer.stateCode,
    },
    lines: lines.map((l) => l.kind === 'plan'
      ? { kind: 'plan', planKey: l.planKey, discountPercent: l.discountPercent === '' ? 0 : Number(l.discountPercent) }
      : { kind: 'custom', description: l.description, sac: l.sac || undefined, quantity: Number(l.quantity || 1), unitInr: Number(l.unitInr) }),
    dueInDays: Number(dueInDays),
    notes,
  }), [mode, customer, buyer, gstinState, lines, dueInDays, notes]);

  // Live totals from the server (the same maths the PDF uses).
  // Asked only once the basics are filled in: an empty form would only get 400s (browser console errors).
  const readyForPreview = /\S+@\S+\.\S+/.test(buyer.email) && buyer.name.trim().length >= 2 && lines.every((l) => (l.kind === 'plan'
    ? Boolean(l.planKey)
    : l.description.trim().length >= 2 && Number(l.unitInr) > 0));
  useEffect(() => {
    if (!open) return;
    const seq = ++previewSeq.current;
    if (!readyForPreview) { setPreview(null); setPreviewError(null); return; }
    const t = setTimeout(() => {
      adminFetch<{ data: any }>('/api/v2/admin/invoicing/proformas/preview', { method: 'POST', body: JSON.stringify(body) })
        .then((r) => { if (seq === previewSeq.current) { setPreview(r.data); setPreviewError(null); } })
        .catch((err) => { if (seq === previewSeq.current) { setPreview(null); setPreviewError(err.message); } });
    }, 450);
    return () => clearTimeout(t);
  }, [body, open, readyForPreview]);

  const setLine = (i: number, patch: Partial<LineForm>) => setLines((ls) => ls.map((l, k) => (k === i ? ({ ...l, ...patch } as LineForm) : l)));
  const hasPlan = lines.some((l) => l.kind === 'plan');
  // "Existing customer" without a chosen account would silently make a lead proforma.
  const needsCustomer = mode === 'customer' && !customer;

  const save = async () => {
    setSaving(true); setError(null);
    try {
      const r = draft
        ? await adminFetch<{ data: Proforma }>(`/api/v2/admin/invoicing/proformas/${draft.id}`, { method: 'PATCH', body: JSON.stringify(body) })
        : await adminFetch<{ data: Proforma }>('/api/v2/admin/invoicing/proformas', { method: 'POST', body: JSON.stringify(body) });
      onSaved(r.data);
    } catch (err: any) {
      setError(err.message || 'Could not save the proforma.');
    } finally {
      setSaving(false);
    }
  };

  const pick = (c: CustomerHit) => {
    setCustomer(c); setHits([]); setSearch('');
    setBuyer((b) => ({ ...b, name: c.fullName || b.name, email: c.email, phone: c.contactNumber || '', gstin: c.companyGstin || b.gstin }));
  };

  return (
    <Dialog open={open} onClose={onClose} wide title={draft ? `Edit draft ${draft.number}` : 'New proforma invoice'} description={options && !options.seller.gstRegistered
      ? "You are not GST-registered: no GST is added. Plan prices come from the server; you can only discount within your role's cap."
      : "Amounts include 18% GST, as on the website. Plan prices come from the server; you can only discount within your role's cap."}>
      <ErrorNote message={error} />
      <div className="space-y-5">
        {/* Recipient */}
        <section className="space-y-2">
          <div className="flex gap-2" role="group" aria-label="Recipient">
            {(['customer', 'lead'] as const).map((m) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => { setMode(m); if (m === 'lead') setCustomer(null); }}
                className={`px-3 py-1.5 rounded-lg text-xs border cursor-pointer ${mode === m ? 'bg-black text-white border-black font-semibold' : 'bg-white text-zinc-700 border-zinc-200 hover:border-zinc-400'}`}>
                {m === 'customer' ? 'Existing customer' : 'Lead (no account yet)'}
              </button>
            ))}
          </div>
          {mode === 'customer' && (customer ? (
            <div className="flex items-center justify-between gap-2 p-3 bg-white border border-zinc-200 rounded-xl text-xs">
              <span className="min-w-0 break-words"><strong>{customer.fullName || customer.email}</strong> · {customer.email}</span>
              {!draft && <button type="button" className={secondaryBtn} onClick={() => setCustomer(null)}>Change</button>}
            </div>
          ) : (
            <div className="relative">
              <label className="relative block">
                <span className="sr-only">Search customers</span>
                <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search a customer by name or email" maxLength={100} className={`${fieldClass} pl-8`} />
              </label>
              {hits.length > 0 && (
                <ul className="absolute z-10 mt-1 w-full bg-white border border-zinc-200 rounded-xl shadow-lg max-h-56 overflow-y-auto">
                  {hits.map((h) => (
                    <li key={h.id}>
                      <button type="button" onClick={() => pick(h)} disabled={h.accountStatus === 'suspended'} className="w-full text-left px-3 py-2 text-xs hover:bg-zinc-50 cursor-pointer disabled:opacity-50">
                        <span className="font-semibold">{h.fullName || '(no name)'}</span> · {h.email}{h.accountStatus === 'suspended' ? ' · suspended' : ''}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </section>

        {/* Buyer details */}
        <section className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><label className={labelClass} htmlFor="b-name">Contact name</label><input id="b-name" value={buyer.name} onChange={(e) => setBuyer({ ...buyer, name: e.target.value })} maxLength={120} className={fieldClass} /></div>
          <div><label className={labelClass} htmlFor="b-company">Company (optional)</label><input id="b-company" value={buyer.company} onChange={(e) => setBuyer({ ...buyer, company: e.target.value })} maxLength={160} className={fieldClass} /></div>
          <div><label className={labelClass} htmlFor="b-email">Email</label><input id="b-email" type="email" value={buyer.email} onChange={(e) => setBuyer({ ...buyer, email: e.target.value })} maxLength={200} className={fieldClass} /></div>
          <div><label className={labelClass} htmlFor="b-phone">Phone (optional)</label><input id="b-phone" value={buyer.phone} onChange={(e) => setBuyer({ ...buyer, phone: e.target.value })} maxLength={20} className={fieldClass} /></div>
          <div><label className={labelClass} htmlFor="b-gstin">Buyer GSTIN (if registered)</label><input id="b-gstin" value={buyer.gstin} onChange={(e) => setBuyer({ ...buyer, gstin: e.target.value.toUpperCase() })} maxLength={15} placeholder="27AAPFU0939F1ZV" className={`${fieldClass} font-mono`} /></div>
          <div>
            <label className={labelClass} htmlFor="b-state">{options && !options.seller.gstRegistered ? 'State (optional)' : 'State (place of supply)'}</label>
            <select id="b-state" value={gstinState || buyer.stateCode} disabled={Boolean(gstinState)} onChange={(e) => setBuyer({ ...buyer, stateCode: e.target.value })} className={fieldClass}>
              <option value="">Choose…</option>
              {(options?.states || []).map((s) => <option key={s.code} value={s.code}>{s.name} ({s.code})</option>)}
            </select>
            {gstinState && <p className="text-[11px] text-zinc-500 mt-1">Taken from the GSTIN.</p>}
          </div>
          <div className="sm:col-span-2"><label className={labelClass} htmlFor="b-address">Billing address (optional)</label><textarea id="b-address" value={buyer.address} onChange={(e) => setBuyer({ ...buyer, address: e.target.value })} maxLength={400} rows={2} className={fieldClass} /></div>
        </section>

        {/* Lines */}
        <section className="space-y-2">
          <p className={labelClass}>Items</p>
          {lines.map((l, i) => (
            <div key={i} className="p-3 bg-white border border-zinc-200 rounded-xl space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-black">#{i + 1} {l.kind === 'plan' ? 'Plan' : 'Custom item'}</span>
                {lines.length > 1 && (
                  <button type="button" aria-label={`Remove item ${i + 1}`} onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))} className="p-1 rounded-lg text-zinc-500 hover:text-red-600 hover:bg-red-50 cursor-pointer"><Trash2 className="h-3.5 w-3.5" /></button>
                )}
              </div>
              {l.kind === 'plan' ? (
                <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_140px] gap-2">
                  <select aria-label={`Plan for item ${i + 1}`} value={l.planKey} onChange={(e) => setLine(i, { planKey: e.target.value })} className={fieldClass}>
                    <option value="">Choose a plan…</option>
                    {(options?.plans || []).map((p) => <option key={p.key} value={p.key}>{p.name}{p.custom ? ' (custom)' : ''} · ₹ {p.priceInr.toLocaleString('en-IN')} · {p.minutes.toLocaleString('en-IN')} min</option>)}
                  </select>
                  <input aria-label={`Discount % for item ${i + 1}`} inputMode="decimal" value={l.discountPercent} onChange={(e) => setLine(i, { discountPercent: e.target.value })} placeholder="Discount %" className={fieldClass} />
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-[minmax(0,1fr)_110px_70px_120px] gap-2">
                  <input aria-label={`Description for item ${i + 1}`} value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} maxLength={300} placeholder="Description (e.g. Onboarding and agent setup)" className={`${fieldClass} col-span-2 sm:col-span-1`} />
                  <input aria-label={`SAC for item ${i + 1}`} value={l.sac} onChange={(e) => setLine(i, { sac: e.target.value.replace(/\D/g, '') })} maxLength={8} placeholder={`SAC ${options?.seller.defaultSac || ''}`} className={`${fieldClass} font-mono`} />
                  <input aria-label={`Quantity for item ${i + 1}`} inputMode="numeric" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value.replace(/\D/g, '') })} placeholder="Qty" className={fieldClass} />
                  <input aria-label={`Price for item ${i + 1}`} inputMode="decimal" value={l.unitInr} onChange={(e) => setLine(i, { unitInr: e.target.value })} placeholder={options && !options.seller.gstRegistered ? '₹ price' : '₹ incl. GST'} className={`${fieldClass} col-span-2 sm:col-span-1`} />
                </div>
              )}
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            {!hasPlan && <button type="button" className={secondaryBtn} onClick={() => setLines((ls) => [...ls, { kind: 'plan', planKey: '', discountPercent: '' }])}><Plus className="h-3.5 w-3.5 inline mr-1" />Add a plan</button>}
            <button type="button" className={secondaryBtn} disabled={lines.length >= 20} onClick={() => setLines((ls) => [...ls, { kind: 'custom', description: '', sac: '', quantity: '1', unitInr: '' }])}><Plus className="h-3.5 w-3.5 inline mr-1" />Add a custom item</button>
          </div>
          {mode === 'lead' && hasPlan && <p className="text-[11px] text-zinc-600">The plan minutes are credited once you link this proforma to the lead's account after they sign up.</p>}
        </section>

        <section className="grid grid-cols-1 sm:grid-cols-[140px_minmax(0,1fr)] gap-3">
          <div><label className={labelClass} htmlFor="due">Due in (days)</label><input id="due" inputMode="numeric" value={dueInDays} onChange={(e) => setDueInDays(e.target.value.replace(/\D/g, ''))} className={fieldClass} /></div>
          <div><label className={labelClass} htmlFor="notes">Notes on the invoice (optional)</label><input id="notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} className={fieldClass} /></div>
        </section>

        {/* Totals from the server */}
        <section aria-live="polite" className="p-3 bg-white border border-zinc-200 rounded-xl text-xs">
          {preview ? (
            <dl className="grid grid-cols-2 gap-y-1">
              {preview.gstMode === 'none' ? (<>
                <dt className="text-zinc-600">GST</dt><dd className="text-right">Not charged (not registered)</dd>
              </>) : (<><dt className="text-zinc-600">Taxable value</dt><dd className="text-right font-mono">{rupees(preview.taxablePaise)}</dd></>)}
              {preview.gstMode === 'none' ? null : preview.gstMode === 'intra' ? (<>
                <dt className="text-zinc-600">CGST 9%</dt><dd className="text-right font-mono">{rupees(preview.cgstPaise)}</dd>
                <dt className="text-zinc-600">SGST 9%</dt><dd className="text-right font-mono">{rupees(preview.sgstPaise)}</dd>
              </>) : (<>
                <dt className="text-zinc-600">IGST 18%</dt><dd className="text-right font-mono">{rupees(preview.igstPaise)}</dd>
              </>)}
              {preview.discountPaise > 0 && (<><dt className="text-zinc-600">Discount given</dt><dd className="text-right font-mono">- {rupees(preview.discountPaise)}</dd></>)}
              <dt className="font-bold text-black">Total payable</dt><dd className="text-right font-mono font-bold text-black" data-testid="preview-total">{rupees(preview.totalPaise)}</dd>
            </dl>
          ) : (
            <p className="text-zinc-600">{previewError || 'Fill in the buyer and items to see the totals.'}</p>
          )}
        </section>

        <div className="flex justify-end gap-2">
          <button type="button" className={secondaryBtn} onClick={onClose}>Close</button>
          {needsCustomer && <span className="self-center text-[11px] text-amber-800">Choose the customer first, or switch to "Lead".</span>}
          <button type="button" className={primaryBtn} disabled={saving || !preview || needsCustomer} onClick={save}>{saving ? 'Saving…' : draft ? 'Save draft' : 'Create draft'}</button>
        </div>
      </div>
    </Dialog>
  );
};
