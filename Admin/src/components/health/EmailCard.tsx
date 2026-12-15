import React, { useEffect, useState } from 'react';
import { Mail, Send } from 'lucide-react';
import { adminFetch } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';

interface SampleResult { to: string; sent: number; failed: { subject: string; error: string }[] }

/**
 * Customer email status (RESEND_API_KEY set on the server or not) and, for the owner, a button that
 * sends one of every customer email to an address of their choice.
 */
export const EmailCard: React.FC<{ status?: string }> = ({ status }) => {
  const { staff, hasPermission } = useAuth();
  const canSend = hasPermission('email:samples');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SampleResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { if (!to && staff?.email) setTo(staff.email); }, [staff?.email]); // eslint-disable-line react-hooks/exhaustive-deps

  const configured = status === 'configured';
  const label = status ? (configured ? 'CONFIGURED' : 'NOT CONFIGURED') : 'PROBING';

  const send = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await adminFetch<{ success: boolean; data: SampleResult }>('/api/v2/admin/email/samples', { method: 'POST', body: JSON.stringify({ to }) });
      setResult(res.data);
    } catch (err: any) {
      setError(err?.message || 'Could not send the sample emails.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-slate-100/60 border border-slate-200 rounded-2xl p-5 space-y-3" data-testid="email-card">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-black flex items-center gap-2">
          <Mail className="h-4 w-4 text-indigo-600" />
          <span>Customer emails (Resend)</span>
        </span>
        <span
          data-testid="email-status"
          className={`text-[10px] px-2 py-0.5 rounded font-mono uppercase font-semibold border ${configured ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20' : status ? 'bg-amber-500/10 text-amber-700 border-amber-500/30' : 'bg-slate-200 text-slate-600 border-slate-300'}`}
        >
          {label}
        </span>
      </div>
      <p className="text-xs text-slate-600">
        {configured
          ? 'KYC, refund, invoice and proforma emails are sent to customers.'
          : status
            ? 'No customer emails are sent. Add RESEND_API_KEY on Render (Environment) and verify your domain in Resend.'
            : 'Checking the email setup...'}
      </p>
      {canSend && (
        <div className="space-y-2 pt-1">
          <label htmlFor="sample-email-to" className="block text-[11px] font-medium text-slate-700">Send one of every customer email to</label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id="sample-email-to"
              type="email"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-black"
            />
            <button
              type="button"
              onClick={send}
              disabled={busy || !to.trim()}
              data-testid="send-sample-emails"
              className="px-3.5 py-2 rounded-xl bg-black hover:bg-zinc-800 text-white text-xs font-medium flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" />
              <span>{busy ? 'Sending...' : 'Send sample emails'}</span>
            </button>
          </div>
          <p className="text-[11px] text-slate-500">7 emails, subjects start with [Sample]. Same code as the real emails; the invoice PDFs say SAMPLE.</p>
          {result && (
            <div role="status" data-testid="sample-email-result" className={`text-xs rounded-xl p-3 border ${result.failed.length ? 'bg-amber-50 border-amber-300 text-amber-800' : 'bg-emerald-50 border-emerald-300 text-emerald-800'}`}>
              {result.sent > 0 && <p>Sent {result.sent} sample email{result.sent === 1 ? '' : 's'} to {result.to}. Check the inbox (and the spam folder).</p>}
              {result.failed.length > 0 && <p>{result.failed.length} not sent: {result.failed[0].error}</p>}
            </div>
          )}
          {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
        </div>
      )}
    </div>
  );
};
