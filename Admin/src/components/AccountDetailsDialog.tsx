import React, { useEffect, useState } from 'react';
import { adminFetch } from '../lib/api';
import { Dialog, ErrorNote, ReasonField, reasonOk, fieldClass, labelClass, primaryBtn, secondaryBtn } from './Dialog';

export interface AccountDetails {
  id: string;
  email: string;
  fullName?: string | null;
  contactNumber?: string | null;
  companyGstin?: string | null;
}

/**
 * Corrects a customer's name, contact number and GSTIN (PATCH /customers/:id/account). Only the
 * fields that changed are sent; the server validates them again and records the reason.
 */
export const AccountDetailsDialog: React.FC<{
  open: boolean;
  customer: AccountDetails;
  onClose: () => void;
  onSaved: (message: string) => void;
}> = ({ open, customer, onClose, onSaved }) => {
  const [form, setForm] = useState({ fullName: '', contactNumber: '', companyGstin: '', reason: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setForm({ fullName: customer.fullName || '', contactNumber: customer.contactNumber || '', companyGstin: customer.companyGstin || '', reason: '' });
    setError(null);
  }, [open, customer]);

  const changes: Record<string, string | null> = {};
  if (form.fullName.trim() !== (customer.fullName || '')) changes.fullName = form.fullName.trim();
  if (form.contactNumber.trim() !== (customer.contactNumber || '')) changes.contactNumber = form.contactNumber.trim();
  if (form.companyGstin.trim().toUpperCase() !== (customer.companyGstin || '')) changes.companyGstin = form.companyGstin.trim().toUpperCase() || null;
  const hasChanges = Object.keys(changes).length > 0;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasChanges || !reasonOk(form.reason)) return;
    try {
      setSaving(true);
      setError(null);
      await adminFetch(`/api/v2/admin/customers/${customer.id}/account`, {
        method: 'PATCH',
        body: JSON.stringify({ ...changes, reason: form.reason.trim() }),
      });
      onSaved('Account details saved.');
    } catch (err: any) {
      setError(err?.message || 'Could not save the account details');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={() => { if (!saving) onClose(); }} title="Edit account details" description="The customer sees “Account details updated by Claritiy Support” in their activity log.">
      <ErrorNote message={error} />
      <form onSubmit={save} className="space-y-4">
        <div>
          <label className={labelClass} htmlFor="acct-email">Email (sign-in address)</label>
          <input id="acct-email" value={customer.email} readOnly disabled className={`${fieldClass} opacity-60`} />
          <p className="text-[11px] text-zinc-500 mt-1">The email is the customer’s sign-in identity and cannot be changed here.</p>
        </div>
        <div>
          <label className={labelClass} htmlFor="acct-name">Name</label>
          <input id="acct-name" value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} maxLength={120} className={fieldClass} />
        </div>
        <div>
          <label className={labelClass} htmlFor="acct-phone">Contact number</label>
          <input id="acct-phone" value={form.contactNumber} onChange={(e) => setForm({ ...form, contactNumber: e.target.value })} placeholder="98765 43210 or +14155550123" maxLength={32} inputMode="tel" className={fieldClass} />
        </div>
        <div>
          <label className={labelClass} htmlFor="acct-gstin">GSTIN (printed on invoices)</label>
          <input id="acct-gstin" value={form.companyGstin} onChange={(e) => setForm({ ...form, companyGstin: e.target.value })} placeholder="27ABCDE1234F1Z5 (optional)" maxLength={15} className={`${fieldClass} uppercase`} />
        </div>
        <ReasonField value={form.reason} onChange={(v) => setForm({ ...form, reason: v })} placeholder="e.g. Customer asked by email to correct the business name" />
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryBtn} disabled={saving}>Cancel</button>
          <button type="submit" className={primaryBtn} disabled={saving || !hasChanges || !reasonOk(form.reason)}>{saving ? 'Saving…' : 'Save changes'}</button>
        </div>
      </form>
    </Dialog>
  );
};
