import React, { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, ClipboardList, Copy, Search, Trash2 } from 'lucide-react';
import { adminFetch } from '../lib/api';
import { fmtDate, inr } from '../lib/format';
import { Dialog, ErrorNote, SuccessNote, dangerBtn, fieldClass, labelClass, secondaryBtn } from '../components/Dialog';

/**
 * Test data cleanup (owner only, docs/TEST_DATA_CLEANUP.md). The owner ticks test accounts or
 * test/trial payments and deletes them for good. Nothing is ticked for you, except the accounts of a
 * list of emails the owner pastes ("Paste emails"). More than 25 accounts are deleted 25 at a time.
 */

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const emailsIn = (text: string): string[] => [...new Set((text.match(EMAIL_RE) || []).map((e) => e.toLowerCase()))];
const BATCH = 25;
interface AccountRow {
  id: string; email: string; fullName: string | null; accountType: string; accountStatus: string; createdAt: string;
  payments: { count: number; amountInr: number }; numbers: number; calls: number;
  signals: string[]; likelyTest: boolean; protected: string | null;
}
interface PaymentRow {
  id: string; userId: string; orderId: string; paymentId: string; planName: string | null; amount: number; status: string | null;
  source: string | null; invoiceNo: string | null; createdAt: string; customer: { id: string; email: string; fullName: string | null } | null;
}
interface AccountResult {
  userId: string; email: string | null; outcome: 'deleted' | 'skipped' | 'failed'; detail?: string;
  numbersReleased: string[]; carrierSubAccounts: { carrier: string; id: string }[];
}

type Tab = 'accounts' | 'payments';

export const TestDataCleanup: React.FC = () => {
  const [tab, setTab] = useState<Tab>('accounts');
  const [filter, setFilter] = useState<'likely' | 'all' | 'pasted'>('likely');
  const [pasted, setPasted] = useState<{ rows: AccountRow[]; notFound: string[]; asked: number } | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteBusy, setPasteBusy] = useState(false);
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [accounts, setAccounts] = useState<{ total: number; pageSize: number; rows: AccountRow[] } | null>(null);
  const [payments, setPayments] = useState<{ total: number; pageSize: number; totalAmountInr: number; rows: PaymentRow[] } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<{ results: AccountResult[]; carrierSubAccounts: { carrier: string; id: string; email: string | null }[] } | null>(null);

  useEffect(() => { const t = setTimeout(() => { setQ(searchInput.trim()); setPage(1); }, 300); return () => clearTimeout(t); }, [searchInput]);
  useEffect(() => { if (filter !== 'pasted') setSelected(new Set()); }, [tab, filter, q, page]);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const qs = new URLSearchParams({ page: String(page), ...(q ? { q } : {}) });
      if (tab === 'accounts' && filter === 'pasted') {
        return;
      } else if (tab === 'accounts') {
        qs.set('filter', filter);
        const r = await adminFetch<{ data: any }>(`/api/v2/admin/cleanup/accounts?${qs.toString()}`);
        setAccounts(r.data && Array.isArray(r.data.rows) ? r.data : { total: 0, pageSize: 50, rows: [] });
      } else {
        const r = await adminFetch<{ data: any }>(`/api/v2/admin/cleanup/payments?${qs.toString()}`);
        setPayments(r.data && Array.isArray(r.data.rows) ? r.data : { total: 0, pageSize: 50, totalAmountInr: 0, rows: [] });
      }
    } catch (err: any) {
      setError(err.message || 'Could not load.');
    } finally {
      setLoading(false);
    }
  }, [tab, filter, q, page]);
  useEffect(() => { load(); }, [load]);

  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const max = tab === 'accounts' ? 500 : 100;
  const accountRows = filter === 'pasted' ? (pasted?.rows || []) : (accounts?.rows || []);
  const selectable = tab === 'accounts' ? accountRows.filter((r) => !r.protected).map((r) => r.id) : (payments?.rows || []).map((r) => r.id);
  const allTicked = selectable.length > 0 && selectable.every((id) => selected.has(id));
  const toggleAll = () => setSelected(allTicked ? new Set() : new Set(selectable.slice(0, max)));
  const selectedAmount = tab === 'payments' ? (payments?.rows || []).filter((r) => selected.has(r.id)).reduce((s, r) => s + r.amount, 0) : 0;

  const openConfirm = () => { setReason(''); setTyped(''); setConfirmOpen(true); };

  const findPasted = async () => {
    const emails = emailsIn(pasteText);
    if (emails.length === 0) { setPasteError('No email addresses found in the pasted text.'); return; }
    if (emails.length > 500) { setPasteError(`${emails.length} emails found; paste at most 500 at a time.`); return; }
    setPasteBusy(true); setPasteError(null);
    try {
      const r = await adminFetch<{ data: { rows: AccountRow[]; notFound: string[] } }>('/api/v2/admin/cleanup/accounts/match', { method: 'POST', body: JSON.stringify({ text: emails.join('\n') }) });
      const rows = Array.isArray(r.data?.rows) ? r.data.rows : [];
      setPasted({ rows, notFound: r.data?.notFound || [], asked: emails.length });
      setFilter('pasted'); setPage(1); setResults(null); setNotice(null);
      setSelected(new Set(rows.filter((x) => !x.protected).map((x) => x.id)));
      setPasteOpen(false);
    } catch (err: any) {
      setPasteError(err.message || 'Could not find the accounts.');
    } finally {
      setPasteBusy(false);
    }
  };
  const runDelete = async () => {
    setBusy(true); setError(null); setNotice(null);
    try {
      if (tab === 'accounts') {
        // The server takes 25 per request: send the selection in batches and add up the results.
        const ids = [...selected];
        const all: { results: AccountResult[]; carrierSubAccounts: { carrier: string; id: string; email: string | null }[]; deleted: number } = { results: [], carrierSubAccounts: [], deleted: 0 };
        try {
          for (let i = 0; i < ids.length; i += BATCH) {
            if (ids.length > BATCH) setProgress(`Deleting ${i + 1}–${Math.min(i + BATCH, ids.length)} of ${ids.length}…`);
            const r = await adminFetch<{ data: any }>('/api/v2/admin/cleanup/accounts/delete', { method: 'POST', body: JSON.stringify({ userIds: ids.slice(i, i + BATCH), confirm: typed, reason: reason.trim() }) });
            all.results.push(...r.data.results); all.carrierSubAccounts.push(...r.data.carrierSubAccounts); all.deleted += r.data.deleted;
          }
        } finally {
          setProgress(null);
          if (all.results.length) {
            setResults(all);
            const gone = new Set(all.results.filter((x) => x.outcome === 'deleted').map((x) => x.userId));
            setPasted((p) => (p ? { ...p, rows: p.rows.filter((x) => !gone.has(x.id)) } : p));
            const skipped = all.results.length - all.deleted;
            setNotice(`${all.deleted} account${all.deleted === 1 ? '' : 's'} deleted${skipped ? `, ${skipped} not deleted (see below)` : ''}.`);
          }
        }
      } else {
        const r = await adminFetch<{ data: any }>('/api/v2/admin/cleanup/payments/delete', { method: 'POST', body: JSON.stringify({ paymentIds: [...selected], confirm: typed, reason: reason.trim() }) });
        setNotice(`${r.data.deleted} payment${r.data.deleted === 1 ? '' : 's'} deleted (${inr(r.data.amountInr)}).`);
      }
      setConfirmOpen(false);
      setSelected(new Set());
      load();
    } catch (err: any) {
      setError(err.message || 'Could not delete.');
      setConfirmOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const total = tab === 'accounts' ? (filter === 'pasted' ? 0 : accounts?.total) : payments?.total;
  const pages = Math.max(1, Math.ceil((total || 0) / 50));
  const tabBtn = (k: Tab, label: string) => (
    <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => { setTab(k); setPage(1); setResults(null); }}
      className={`px-3 py-1.5 rounded-lg text-xs border cursor-pointer ${tab === k ? 'bg-black text-white border-black font-semibold' : 'bg-white text-zinc-700 border-zinc-200 hover:border-zinc-400'}`}>{label}</button>
  );

  return (
    <div className="space-y-6 min-w-0">
      <div className="min-w-0">
        <h1 className="text-xl font-bold text-black flex items-center gap-2"><Trash2 className="h-5 w-5" /><span>Test data cleanup</span></h1>
        <p className="text-xs text-zinc-600 mt-1">Delete test accounts and test or trial payments for good. Only you (owner) see this page. Every deletion is saved in the audit log and cannot be undone.</p>
      </div>

      <SuccessNote message={notice} />
      <ErrorNote message={error} />

      {results && results.results.some((r) => r.outcome !== 'deleted') && (
        <div role="status" className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs space-y-1">
          <p className="font-semibold">Not deleted</p>
          {results.results.filter((r) => r.outcome !== 'deleted').map((r) => <p key={r.userId} className="break-words"><span className="font-mono">{r.email || r.userId}</span>: {r.detail}</p>)}
        </div>
      )}
      {results && results.carrierSubAccounts.length > 0 && (
        <div role="note" data-testid="carrier-subaccounts" className="p-3 rounded-xl bg-zinc-50 border border-zinc-300 text-xs space-y-2">
          <p className="font-semibold text-black">Delete these sub-accounts in the carrier console</p>
          <p className="text-zinc-600">The accounts are deleted here and their numbers were returned. The carrier API cannot delete sub-accounts, so remove these by hand (Vobiz console &gt; Sub-accounts).</p>
          <ul className="space-y-1">
            {results.carrierSubAccounts.map((s) => <li key={`${s.carrier}-${s.id}`} className="font-mono break-all">{s.carrier}: {s.id}{s.email ? ` (${s.email})` : ''}</li>)}
          </ul>
          <button type="button" className={`${secondaryBtn} flex items-center gap-1.5`} onClick={() => navigator.clipboard?.writeText(results.carrierSubAccounts.map((s) => `${s.carrier}\t${s.id}\t${s.email || ''}`).join('\n')).catch(() => undefined)}><Copy className="h-3.5 w-3.5" />Copy list</button>
        </div>
      )}

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="What to delete">
        {tabBtn('accounts', 'Test accounts')}
        {tabBtn('payments', 'Test payments')}
      </div>

      <div className="bg-zinc-50 border border-zinc-200 rounded-2xl p-4 space-y-3">
        {tab === 'accounts' ? (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Which accounts">
            {([['likely', 'Looks like a test'], ['all', 'All accounts'], ...(pasted ? [['pasted', 'Pasted list']] : [])] as Array<['likely' | 'all' | 'pasted', string]>).map(([k, label]) => (
              <button key={k} type="button" aria-pressed={filter === k} onClick={() => { setFilter(k); setPage(1); if (k === 'pasted') setSelected(new Set((pasted?.rows || []).filter((x) => !x.protected).map((x) => x.id))); }}
                className={`px-3 py-1.5 rounded-lg text-xs border cursor-pointer ${filter === k ? 'bg-black text-white border-black font-semibold' : 'bg-white text-zinc-700 border-zinc-200 hover:border-zinc-400'}`}>{label}</button>
            ))}
            <button type="button" onClick={() => { setPasteError(null); setPasteOpen(true); }} className={`${secondaryBtn} flex items-center gap-1.5`}><ClipboardList className="h-3.5 w-3.5" />Paste emails</button>
          </div>
        ) : (
          <p className="text-xs text-zinc-700">All recorded payments: <strong>{payments?.total ?? 0}</strong> · {inr(payments?.totalAmountInr || 0)}. Deleting a payment removes it, its invoice and any proforma it paid; the account keeps its plan and minutes (delete the account to remove those too).</p>
        )}
        {tab === 'accounts' && filter === 'pasted' && pasted && (
          <div role="status" data-testid="pasted-summary" className="text-xs text-zinc-700 space-y-1">
            <p>
              <strong>{pasted.rows.length}</strong> of {pasted.asked} pasted email{pasted.asked === 1 ? '' : 's'} have an account here
              {pasted.rows.some((r) => r.protected) ? `; ${pasted.rows.filter((r) => r.protected).length} cannot be deleted (reason shown)` : ''}. The ones that can be deleted are ticked: check the list, untick any you want to keep, then Delete.
            </p>
            {pasted.notFound.length > 0 && <p className="text-zinc-500 break-words">No account (already deleted or never signed up): {pasted.notFound.join(', ')}</p>}
          </div>
        )}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <label className={`relative w-full sm:max-w-sm ${tab === 'accounts' && filter === 'pasted' ? 'invisible' : ''}`}>
            <span className="sr-only">Search</span>
            <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder={tab === 'accounts' ? 'Email or name' : 'Payment id, order id or plan'} maxLength={100} className="w-full pl-8 pr-3 py-2 bg-white border border-zinc-200 rounded-xl text-xs text-black placeholder-zinc-500 focus:outline-none focus:border-zinc-500" />
          </label>
          <button type="button" disabled={selected.size === 0} onClick={openConfirm} className={`${dangerBtn} flex items-center gap-1.5 justify-center`}>
            <Trash2 className="h-3.5 w-3.5" />Delete {selected.size || ''} selected{tab === 'payments' && selected.size ? ` (${inr(selectedAmount)})` : ''}
          </button>
        </div>
      </div>

      <div className="bg-white border border-zinc-200 rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          {tab === 'accounts' ? (
            <table className="w-full min-w-[860px] text-xs">
              <thead><tr className="text-left text-[11px] uppercase font-mono text-zinc-500 border-b border-zinc-200 bg-zinc-50">
                <th className="p-3 w-10"><input type="checkbox" aria-label="Tick all on this page" checked={allTicked} onChange={toggleAll} /></th>
                <th className="p-3">Account</th><th className="p-3">Created</th><th className="p-3 text-right">Payments</th><th className="p-3 text-right">Numbers</th><th className="p-3 text-right">Calls</th><th className="p-3">Why it may be a test</th>
              </tr></thead>
              <tbody>
                {accountRows.map((r) => (
                  <tr key={r.id} className={`border-b border-zinc-100 last:border-0 ${selected.has(r.id) ? 'bg-red-50/40' : ''}`}>
                    <td className="p-3">{r.protected ? <span title={r.protected} className="text-zinc-400">—</span> : <input type="checkbox" aria-label={`Select ${r.email}`} checked={selected.has(r.id)} onChange={() => toggle(r.id)} />}</td>
                    <td className="p-3 min-w-0"><span className="font-semibold text-black block truncate max-w-[260px]">{r.email}</span><span className="text-zinc-500 block truncate max-w-[260px]">{r.fullName || '—'} · {r.accountType}</span></td>
                    <td className="p-3 whitespace-nowrap">{fmtDate(r.createdAt)}</td>
                    <td className="p-3 text-right font-mono whitespace-nowrap">{r.payments.count ? `${r.payments.count} · ${inr(r.payments.amountInr)}` : '—'}</td>
                    <td className="p-3 text-right font-mono">{r.numbers || '—'}</td>
                    <td className="p-3 text-right font-mono">{r.calls || '—'}</td>
                    <td className="p-3">{r.protected ? <span className="text-zinc-500">{r.protected}</span> : r.signals.length ? r.signals.join(', ') : <span className="text-zinc-400">nothing: looks real</span>}</td>
                  </tr>
                ))}
                {!loading && (filter === 'pasted' ? !!pasted : !!accounts) && accountRows.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-zinc-600">{filter === 'pasted' ? 'None of the pasted emails has an account left.' : filter === 'likely' ? 'No account looks like a test. Switch to "All accounts" to pick others.' : 'No accounts match.'}</td></tr>}
              </tbody>
            </table>
          ) : (
            <table className="w-full min-w-[860px] text-xs">
              <thead><tr className="text-left text-[11px] uppercase font-mono text-zinc-500 border-b border-zinc-200 bg-zinc-50">
                <th className="p-3 w-10"><input type="checkbox" aria-label="Tick all on this page" checked={allTicked} onChange={toggleAll} /></th>
                <th className="p-3">Date</th><th className="p-3">Customer</th><th className="p-3">For</th><th className="p-3 text-right">Amount</th><th className="p-3">Status</th><th className="p-3">Payment id</th><th className="p-3">Invoice</th>
              </tr></thead>
              <tbody>
                {(payments?.rows || []).map((r) => (
                  <tr key={r.id} className={`border-b border-zinc-100 last:border-0 ${selected.has(r.id) ? 'bg-red-50/40' : ''}`}>
                    <td className="p-3"><input type="checkbox" aria-label={`Select payment ${r.paymentId}`} checked={selected.has(r.id)} onChange={() => toggle(r.id)} /></td>
                    <td className="p-3 whitespace-nowrap">{fmtDate(r.createdAt)}</td>
                    <td className="p-3"><span className="block truncate max-w-[220px]">{r.customer?.email || 'account deleted'}</span></td>
                    <td className="p-3">{r.planName === 'phone_number' ? 'Phone number' : r.planName || '—'}</td>
                    <td className="p-3 text-right font-mono">{inr(r.amount)}</td>
                    <td className="p-3">{r.status || '—'}</td>
                    <td className="p-3 font-mono break-all max-w-[180px]">{r.paymentId}</td>
                    <td className="p-3 font-mono">{r.invoiceNo || '—'}</td>
                  </tr>
                ))}
                {!loading && payments && payments.rows.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-zinc-600">No payments recorded.</td></tr>}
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

      <Dialog open={confirmOpen} title={tab === 'accounts' ? `Delete ${selected.size} account${selected.size === 1 ? '' : 's'} for good?` : `Delete ${selected.size} payment${selected.size === 1 ? '' : 's'} for good?`} onClose={() => { if (!busy) setConfirmOpen(false); }}>
        <div className="space-y-3 text-xs">
          <p className="text-zinc-700">
            {tab === 'accounts'
              ? 'Each account loses its login, agents, calls, numbers (returned to the carrier), KYC files, payments and invoices. An account whose number cannot be returned yet is left alone. This cannot be undone.'
              : `These payments (${inr(selectedAmount)}) and their invoices are removed from revenue and the books. This cannot be undone.`}
          </p>
          <div>
            <label htmlFor="cleanup-reason" className={labelClass}>Reason (saved in the audit log)</label>
            <textarea id="cleanup-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} placeholder="e.g. test accounts made before launch" className={fieldClass} />
          </div>
          <div>
            <label htmlFor="cleanup-confirm" className={labelClass}>Type DELETE to confirm</label>
            <input id="cleanup-confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className={fieldClass} />
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" disabled={busy} onClick={() => setConfirmOpen(false)} className={secondaryBtn}>Cancel</button>
            <button type="button" disabled={busy || typed !== 'DELETE' || reason.trim().length < 5} onClick={runDelete} className={dangerBtn}>{busy ? (progress || 'Deleting…') : 'Delete for good'}</button>
          </div>
          {progress && <p role="status" className="text-zinc-600">{progress} Keep this page open.</p>}
        </div>
      </Dialog>

      <Dialog open={pasteOpen} title="Paste the accounts to delete" description="Paste emails, or copy rows straight from the Customers page: every email address in the text is picked up." onClose={() => { if (!pasteBusy) setPasteOpen(false); }}>
        <div className="space-y-3 text-xs">
          <div>
            <label htmlFor="cleanup-paste" className={labelClass}>Emails</label>
            <textarea id="cleanup-paste" value={pasteText} onChange={(e) => setPasteText(e.target.value)} rows={8} maxLength={100000} placeholder={'test-1@example.com\ntest-2@example.com'} className={`${fieldClass} font-mono`} />
            <p className="text-zinc-500 mt-1">{emailsIn(pasteText).length} email address{emailsIn(pasteText).length === 1 ? '' : 'es'} found. Only exact matches are shown; nothing is deleted yet.</p>
          </div>
          <ErrorNote message={pasteError} />
          <div className="flex justify-end gap-2">
            <button type="button" disabled={pasteBusy} onClick={() => setPasteOpen(false)} className={secondaryBtn}>Cancel</button>
            <button type="button" disabled={pasteBusy || emailsIn(pasteText).length === 0} onClick={findPasted} className={dangerBtn}>{pasteBusy ? 'Finding…' : 'Find these accounts'}</button>
          </div>
        </div>
      </Dialog>
    </div>
  );
};
