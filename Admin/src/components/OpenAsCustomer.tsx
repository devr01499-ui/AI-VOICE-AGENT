import React, { useState } from 'react';
import { ExternalLink, Copy, Check, MonitorSmartphone } from 'lucide-react';
import { adminFetch } from '../lib/api';
import { Dialog, ErrorNote, ReasonField, reasonOk, primaryBtn, secondaryBtn, fieldClass, labelClass } from './Dialog';

interface SupportLink {
  url: string;
  linkExpiresAt: string;
  linkValidMinutes: number;
  customerEmail: string;
}

/**
 * Owner only: "Open as customer" (server: POST /api/v2/admin/customers/:id/support-link).
 * A single-use link opens this customer's own dashboard for 60 minutes in a separate tab. Payments,
 * login/identity and saved API keys stay blocked there, and every visit and change is audited.
 */
export const OpenAsCustomer: React.FC<{ customerId: string; customerEmail: string }> = ({ customerId, customerEmail }) => {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<SupportLink | null>(null);
  const [copied, setCopied] = useState(false);

  const close = () => {
    if (loading) return;
    setOpen(false);
    setReason('');
    setError(null);
    setLink(null);
    setCopied(false);
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reasonOk(reason)) return;
    setLoading(true);
    setError(null);
    try {
      const res = await adminFetch<{ success: boolean; data: SupportLink }>(`/api/v2/admin/customers/${customerId}/support-link`, {
        method: 'POST',
        body: JSON.stringify({ reason: reason.trim() }),
      });
      setLink(res.data);
    } catch (err: any) {
      setError(err?.message || 'The link could not be created.');
    } finally {
      setLoading(false);
    }
  };

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
    } catch {
      setError('Copy failed. Use "Open dashboard" instead.');
    }
  };

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        title="Open this customer's dashboard"
        data-testid="open-as-customer"
        className="px-3 py-2 bg-zinc-100 hover:bg-zinc-200 text-zinc-800 rounded-xl text-xs font-medium flex items-center gap-1.5 border border-zinc-200 cursor-pointer"
      >
        <MonitorSmartphone className="h-3.5 w-3.5" />
        <span>Open as customer</span>
      </button>

      <Dialog
        open={open}
        onClose={close}
        title="Open as customer"
        description="Opens this customer's own dashboard in a new tab for 60 minutes. You can make changes there. Payments, login and identity settings, and saved API keys stay blocked. Every visit and change is recorded in the audit log under your name. The customer is not notified."
      >
        {!link ? (
          <form onSubmit={create} className="space-y-4">
            <ErrorNote message={error} />
            <div>
              <label className={labelClass}>Customer</label>
              <input value={customerEmail} readOnly className={`${fieldClass} bg-zinc-50`} />
            </div>
            <ReasonField value={reason} onChange={setReason} placeholder="Why you are opening this account (e.g. ticket number)" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={close} className={secondaryBtn} disabled={loading}>Cancel</button>
              <button type="submit" className={primaryBtn} disabled={loading || !reasonOk(reason)}>{loading ? 'Creating…' : 'Create link'}</button>
            </div>
          </form>
        ) : (
          <div className="space-y-4" data-testid="support-link-ready">
            <ErrorNote message={error} />
            <p className="text-xs text-zinc-700">
              The link works <strong>once</strong>, within {link.linkValidMinutes} minutes. Do not share it: whoever opens it first gets the support view.
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={copy} className={`${secondaryBtn} flex items-center gap-1.5`}>
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copied' : 'Copy link'}
              </button>
              <a
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setTimeout(close, 300)}
                className={`${primaryBtn} flex items-center gap-1.5 no-underline`}
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open dashboard
              </a>
            </div>
          </div>
        )}
      </Dialog>
    </>
  );
};
