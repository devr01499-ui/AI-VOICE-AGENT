import React, { useCallback, useEffect, useState } from 'react';
import { Wallet, RefreshCw, AlertTriangle } from 'lucide-react';
import { adminFetch } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { ErrorNote, SuccessNote, ReasonField, reasonOk, fieldClass, labelClass, primaryBtn, secondaryBtn } from './Dialog';

/** Mirrors carrierBalanceView() in server/src/services/CarrierBalanceService.ts. */
interface CarrierBalance {
  configured: boolean;
  ok: boolean;
  balance: number | null;
  availableBalance: number | null;
  currency: string;
  checkedAt: string;
  error: string | null;
  lowBalanceInr: number;
  low: boolean;
  openAlert: { id: string; createdAt: string } | null;
}

/** Money with paise; an unknown amount is never shown as zero. */
function rupees(n: number | null | undefined): string {
  return typeof n === 'number' && Number.isFinite(n)
    ? `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : '—';
}

/**
 * Control Panel card (owner only): the carrier main account's balance, read by the server with its
 * own credentials, and the level under which the owner is alerted (console + email). Customers'
 * number claims are paid from this account.
 */
export const CarrierBalanceCard: React.FC = () => {
  const [data, setData] = useState<CarrierBalance | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [level, setLevel] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async (refresh = false) => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await adminFetch<{ success: boolean; data: CarrierBalance }>(`/api/v2/admin/carrier-balance${refresh ? '?refresh=1' : ''}`);
      setData(res.data);
      setLevel((prev) => (prev === '' ? String(res.data.lowBalanceInr) : prev));
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load the carrier balance');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const levelNum = level.trim() === '' ? NaN : Number(level);
  const levelValid = Number.isInteger(levelNum) && levelNum >= 0 && levelNum <= 10_000_000;
  const levelChanged = data !== null && levelValid && levelNum !== data.lowBalanceInr;

  const saveLevel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!levelChanged || !reasonOk(reason)) return;
    setSaving(true);
    setSaveError(null);
    setNotice(null);
    try {
      const res = await adminFetch<{ success: boolean; data: CarrierBalance }>('/api/v2/admin/carrier-balance/alert-level', {
        method: 'PUT',
        body: JSON.stringify({ lowBalanceInr: levelNum, reason: reason.trim() }),
      });
      setData(res.data);
      setLevel(String(res.data.lowBalanceInr));
      setReason('');
      setNotice(levelNum === 0 ? 'Saved. Low-balance alerts are off.' : `Saved. You will be alerted when the balance is under ${rupees(levelNum)}.`);
    } catch (err: any) {
      setSaveError(err?.message || 'Could not save the alert level');
    } finally {
      setSaving(false);
    }
  };

  const spendable = data ? (data.availableBalance ?? data.balance) : null;

  return (
    <section className="p-5 bg-white border border-zinc-200 rounded-2xl space-y-4 min-w-0" data-testid="carrier-balance-card">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-bold text-black flex items-center gap-2"><Wallet className="h-4 w-4" /> Carrier main account balance</h2>
          <p className="text-xs text-zinc-600 mt-1">Customers' phone number claims are paid from this account. Top it up in the carrier console.</p>
        </div>
        <button type="button" onClick={() => load(true)} disabled={loading} className={secondaryBtn + ' flex items-center gap-1.5 self-start'}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Check now
        </button>
      </div>

      {loadError && <ErrorNote message={loadError} />}

      {!data && loading && <p className="text-xs text-zinc-500">Checking the balance…</p>}

      {data && (
        <>
          {data.ok ? (
            <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
              <div>
                <p className={labelClass}>Available to spend</p>
                <p className={`text-2xl font-bold font-mono ${data.low ? 'text-red-600' : 'text-black'}`} data-testid="carrier-balance-amount">{rupees(spendable)}</p>
              </div>
              {data.balance !== null && data.availableBalance !== null && data.balance !== data.availableBalance && (
                <div>
                  <p className={labelClass}>Total (incl. reserved)</p>
                  <p className="text-sm font-mono text-zinc-700">{rupees(data.balance)}</p>
                </div>
              )}
              <p className="text-[11px] text-zinc-500">Checked {fmtDateTime(data.checkedAt)}{data.currency !== 'INR' ? ` · ${data.currency}` : ''}</p>
            </div>
          ) : (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 break-words" data-testid="carrier-balance-unavailable">
              <p className="font-semibold">Balance not available</p>
              <p className="mt-0.5">{data.error}</p>
            </div>
          )}

          {data.low && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800 flex gap-2" data-testid="carrier-balance-low">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <p>Under your alert level of {rupees(data.lowBalanceInr)}. Number claims fail when the balance runs out: top it up now.{data.openAlert ? ` Alert raised ${fmtDateTime(data.openAlert.createdAt)}.` : ''}</p>
            </div>
          )}

          <form onSubmit={saveLevel} className="pt-3 border-t border-zinc-100 grid gap-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] sm:items-end">
            <div>
              <label className={labelClass} htmlFor="carrier-low-level">Alert me under (₹)</label>
              <input
                id="carrier-low-level"
                type="number"
                min={0}
                max={10000000}
                step={1}
                value={level}
                onChange={(e) => setLevel(e.target.value)}
                className={fieldClass + ' font-mono'}
              />
              {!levelValid && level.trim() !== '' && <p className="text-[10px] text-red-700 mt-1">Whole rupees from 0 to 1,00,00,000 (0 turns alerts off).</p>}
            </div>
            {levelChanged ? <ReasonField value={reason} onChange={setReason} placeholder="Why change the alert level?" /> : <p className="text-[11px] text-zinc-500">Checked every 30 minutes; you get one alert (here and by email) until the balance is back above this level.</p>}
            <button type="submit" className={primaryBtn} disabled={!levelChanged || !reasonOk(reason) || saving}>{saving ? 'Saving…' : 'Save level'}</button>
          </form>
          <ErrorNote message={saveError} />
          <SuccessNote message={notice} />
        </>
      )}
    </section>
  );
};
