import React, { useEffect, useState } from 'react';
import { adminFetch } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { Dialog, ErrorNote, ReasonField, SuccessNote, fieldClass, labelClass, primaryBtn, reasonOk, secondaryBtn } from '../Dialog';
import { FormOptions, SellerProfile } from '../../lib/invoicing';

interface Props { open: boolean; onClose: () => void; onSaved: (s: SellerProfile) => void; states: FormOptions['states'] }

const FIELDS: { key: keyof SellerProfile; label: string; max: number; wide?: boolean; mono?: boolean; hint?: string }[] = [
  { key: 'legalName', label: 'Legal name (as on the GST certificate)', max: 200, wide: true },
  { key: 'tradeName', label: 'Brand name on the invoice', max: 120 },
  { key: 'gstin', label: 'GSTIN (leave empty until registered)', max: 15, mono: true, hint: 'The state is taken from the GSTIN.' },
  { key: 'pan', label: 'PAN', max: 10, mono: true },
  { key: 'addressLine1', label: 'Address line 1', max: 200, wide: true },
  { key: 'addressLine2', label: 'Address line 2', max: 200, wide: true },
  { key: 'city', label: 'City', max: 80 },
  { key: 'pincode', label: 'PIN code', max: 6, mono: true },
  { key: 'email', label: 'Billing email (replies go here)', max: 200 },
  { key: 'phone', label: 'Phone', max: 20 },
  { key: 'defaultSac', label: 'Default SAC code', max: 8, mono: true, hint: 'Confirm the right SAC with your CA.' },
  { key: 'website', label: 'Website', max: 120 },
  { key: 'bankAccountName', label: 'Bank account name', max: 120 },
  { key: 'bankName', label: 'Bank', max: 120 },
  { key: 'bankAccountNumber', label: 'Account number', max: 20, mono: true },
  { key: 'bankIfsc', label: 'IFSC', max: 11, mono: true },
  { key: 'upiId', label: 'UPI ID (optional)', max: 100 },
];

/** The company details printed on every invoice. Owner edits; everyone else reads. */
export const SellerDialog: React.FC<Props> = ({ open, onClose, onSaved, states }) => {
  const { hasPermission } = useAuth();
  const canEdit = hasPermission('invoices:settings');
  const [form, setForm] = useState<Partial<SellerProfile>>({});
  const [loaded, setLoaded] = useState<SellerProfile | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null); setNotice(null); setReason('');
    adminFetch<{ data: SellerProfile }>('/api/v2/admin/invoicing/seller')
      .then((r) => { setLoaded(r.data); setForm(r.data); })
      .catch((err) => setError(err.message || 'Could not load the seller details.'));
  }, [open]);

  const save = async () => {
    setSaving(true); setError(null); setNotice(null);
    try {
      const body: Record<string, string> = { reason: reason.trim() };
      for (const f of FIELDS) body[f.key] = String(form[f.key] ?? '');
      body.terms = String(form.terms ?? '');
      if (!form.gstin) body.stateCode = String(form.stateCode ?? '');
      const r = await adminFetch<{ data: SellerProfile }>('/api/v2/admin/invoicing/seller', { method: 'PUT', body: JSON.stringify(body) });
      setLoaded(r.data); setForm(r.data); setReason('');
      setNotice(!r.data.complete ? 'Saved. The legal name and address are still needed on invoices.' : r.data.gstin ? 'Saved. New invoices carry these details and GST.' : 'Saved. New invoices carry these details, without GST.');
      onSaved(r.data);
    } catch (err: any) {
      setError(err.message || 'Could not save.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} wide title="Seller details on invoices" description={canEdit ? 'Printed on every proforma and tax invoice. Changes apply to documents issued from now on.' : 'Only the owner can change these details.'}>
      <SuccessNote message={notice} />
      <ErrorNote message={error} />
      {loaded && !loaded.complete && <p className="mb-3 p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">Every invoice needs your legal name and address.</p>}
      {loaded && !loaded.gstin && <p className="mb-3 p-3 rounded-xl bg-zinc-100 border border-zinc-200 text-zinc-700 text-xs">Not GST-registered: leave the GSTIN empty and invoices carry no GST. When you register, enter the GSTIN here; new proformas then add 18% GST and paid ones get a GST tax invoice.</p>}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {FIELDS.map((f) => (
          <div key={f.key} className={f.wide ? 'sm:col-span-2' : ''}>
            <label className={labelClass} htmlFor={`seller-${f.key}`}>{f.label}</label>
            <input id={`seller-${f.key}`} value={String(form[f.key] ?? '')} readOnly={!canEdit} maxLength={f.max}
              onChange={(e) => setForm({ ...form, [f.key]: ['gstin', 'pan', 'bankIfsc'].includes(f.key) ? e.target.value.toUpperCase() : e.target.value })}
              className={`${fieldClass} ${f.mono ? 'font-mono' : ''} ${canEdit ? '' : 'bg-zinc-100'}`} />
            {f.hint && <p className="text-[11px] text-zinc-500 mt-1">{f.hint}</p>}
          </div>
        ))}
        {!form.gstin && (
          <div>
            <label className={labelClass} htmlFor="seller-state">State (without a GSTIN)</label>
            <select id="seller-state" value={form.stateCode || ''} disabled={!canEdit} onChange={(e) => setForm({ ...form, stateCode: e.target.value || null })} className={fieldClass}>
              <option value="">Choose…</option>
              {states.map((s) => <option key={s.code} value={s.code}>{s.name} ({s.code})</option>)}
            </select>
          </div>
        )}
        <div className="sm:col-span-2">
          <label className={labelClass} htmlFor="seller-terms">Payment terms on proformas</label>
          <textarea id="seller-terms" value={form.terms || ''} readOnly={!canEdit} maxLength={1000} rows={3} onChange={(e) => setForm({ ...form, terms: e.target.value })} className={`${fieldClass} ${canEdit ? '' : 'bg-zinc-100'}`} />
        </div>
      </div>
      {canEdit && <div className="mt-4"><ReasonField value={reason} onChange={setReason} placeholder="e.g. GST registration received" /></div>}
      <div className="flex justify-end gap-2 mt-4">
        <button type="button" className={secondaryBtn} onClick={onClose}>Close</button>
        {canEdit && <button type="button" className={primaryBtn} disabled={saving || !reasonOk(reason)} onClick={save}>{saving ? 'Saving…' : 'Save details'}</button>}
      </div>
    </Dialog>
  );
};
