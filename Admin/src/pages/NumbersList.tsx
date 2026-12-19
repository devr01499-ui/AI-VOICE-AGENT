import React, { useEffect, useState } from 'react';
import { adminFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { fmtDate, fmtDateTime } from '../lib/format';
import { Dialog, ErrorNote, ReasonField, reasonOk, fieldClass, labelClass, primaryBtn, secondaryBtn } from '../components/Dialog';
import { Hash, CheckCircle2, AlertCircle, Clock, AlertTriangle, RefreshCw, ShieldAlert, ArrowRight, Link2, Info } from 'lucide-react';

interface NumbersListProps {
  onSelectCustomer?: (customerId: string) => void;
}

interface NumberRow {
  id: string;
  phoneNumber: string;
  telephonyProvider: string;
  status: string;
  kycStatus: string;
  purchasedAt: string;
  region: string | null;
  /** 'managed' = Claritiy rents it on its carrier account; 'byoc' = the customer's own carrier account. */
  source: 'managed' | 'byoc' | string;
  inboundLinkedAt: string | null;
  userId: string;
  user: { id: string; email: string; fullName: string | null } | null;
  agent: { id: string; name: string } | null;
  connection: { id: string; provider: string; status: string } | null;
  releasePending: { since: string | null; reason: string | null; retryAfter: string | null } | null;
}

interface ConnectionRow {
  id: string;
  provider: string;
  status: string;
  authIdMasked: string | null;
  inboundApplicationReady: boolean;
  lastHealthAt: string | null;
  lastHealthError: string | null;
  lastBalance: number | null;
  balanceCurrency: string | null;
  lowBalanceAt: string | null;
  connectedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  user: { id: string; email: string; fullName: string | null } | null;
  numbers: number;
  numbersInboundReady: number;
}

const carrierName = (p: string | null | undefined) => (p === 'vobiz' ? 'Vobiz' : p === 'plivo' ? 'Plivo' : (p || '').toUpperCase());

/** Plain words for every number state (CallService.NUMBER_OUT_OF_SERVICE: release_pending and disconnected never call). */
const NUMBER_STATUS: Record<string, { label: string; cls: string }> = {
  active: { label: 'Active', cls: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20' },
  activation_pending: { label: 'Activating', cls: 'bg-amber-500/10 text-amber-700 border-amber-500/20' },
  inactive: { label: 'Inactive', cls: 'bg-slate-200 text-slate-600 border-slate-300' },
  release_pending: { label: 'Deleted · carrier still holds it', cls: 'bg-orange-500/10 text-orange-700 border-orange-500/30' },
  disconnected: { label: 'Carrier account disconnected', cls: 'bg-red-500/10 text-red-700 border-red-500/20' },
};
const statusOf = (s: string) => NUMBER_STATUS[s] || { label: s, cls: 'bg-slate-200 text-slate-600 border-slate-300' };

const CONNECTION_STATUS: Record<string, { label: string; cls: string }> = {
  active: { label: 'Connected', cls: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20' },
  pending_validation: { label: 'Checking keys', cls: 'bg-amber-500/10 text-amber-700 border-amber-500/20' },
  invalid_credentials: { label: 'Keys no longer work', cls: 'bg-red-500/10 text-red-700 border-red-500/20' },
  revoked: { label: 'Disconnected', cls: 'bg-slate-200 text-slate-600 border-slate-300' },
};
const connStatusOf = (s: string) => CONNECTION_STATUS[s] || { label: s, cls: 'bg-slate-200 text-slate-600 border-slate-300' };

const NUMBER_FILTERS: Array<[string, string, (n: NumberRow) => boolean]> = [
  ['all', 'All', () => true],
  ['in_use', 'In use', (n) => n.status === 'active' || n.status === 'activation_pending'],
  ['release_pending', 'Deleted, carrier still holds', (n) => n.status === 'release_pending'],
  ['disconnected', 'Carrier disconnected', (n) => n.status === 'disconnected'],
  ['byoc', 'Own carrier account', (n) => n.source === 'byoc'],
  ['managed', 'Claritiy managed', (n) => n.source !== 'byoc'],
];

export const NumbersList: React.FC<NumbersListProps> = ({ onSelectCustomer }) => {
  const [activeTab, setActiveTab] = useState<'numbers' | 'connections' | 'alerts'>('numbers');
  const [numbers, setNumbers] = useState<NumberRow[]>([]);
  const [numberFilter, setNumberFilter] = useState('all');
  const [connections, setConnections] = useState<ConnectionRow[]>([]);
  const [managedNumbers, setManagedNumbers] = useState<boolean | null>(null);
  // Release again: a deleted Claritiy number the carrier would not release yet.
  const [releaseTarget, setReleaseTarget] = useState<NumberRow | null>(null);
  const [releaseReason, setReleaseReason] = useState('');
  const [releaseBusy, setReleaseBusy] = useState(false);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [alertsData, setAlertsData] = useState<{
    failedOrders: any[];
    verifiedUsersWithoutNumber: any[];
    systemAlerts: any[];
    managedNumbers?: boolean;
  }>({
    failedOrders: [],
    verifiedUsersWithoutNumber: [],
    systemAlerts: [],
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryMessage, setRetryMessage] = useState<string | null>(null);
  const { hasPermission } = useAuth();
  const canResolve = hasPermission('numbers:activate');
  // Resolve dialog: a failed order (after refunding / assigning by hand) or an internal alert.
  const [resolveTarget, setResolveTarget] = useState<{ kind: 'order' | 'alert'; id: string; label: string } | null>(null);
  const [resolution, setResolution] = useState('refunded');
  const [resolveReason, setResolveReason] = useState('');
  const [resolveBusy, setResolveBusy] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);

  async function loadNumbers() {
    try {
      setLoading(true);
      setLoadError(null);
      const res = await adminFetch<{ success: boolean; data: NumberRow[] }>('/api/v2/admin/numbers');
      if (res.success) setNumbers(res.data);
    } catch (err: any) {
      setLoadError(err?.message || 'Failed to load phone numbers');
    } finally {
      setLoading(false);
    }
  }

  async function loadConnections(showSpinner: boolean) {
    try {
      if (showSpinner) setLoading(true);
      setLoadError(null);
      const res = await adminFetch<{ success: boolean; data: ConnectionRow[]; summary: { managedNumbers: boolean } }>('/api/v2/admin/carrier-connections');
      if (res.success) {
        setConnections(res.data);
        setManagedNumbers(res.summary?.managedNumbers ?? null);
      }
    } catch (err: any) {
      if (showSpinner) setLoadError(err?.message || 'Failed to load carrier accounts');
    } finally {
      if (showSpinner) setLoading(false);
    }
  }

  async function submitRelease(e: React.FormEvent) {
    e.preventDefault();
    if (!releaseTarget || !reasonOk(releaseReason)) return;
    setReleaseBusy(true);
    setReleaseError(null);
    try {
      const res = await adminFetch<{ data: { released: boolean; retryAfter: string | null } }>(`/api/v2/admin/numbers/${releaseTarget.id}/retry-release`, { method: 'POST', body: JSON.stringify({ reason: releaseReason.trim() }) });
      setRetryMessage(res.data.released
        ? `${releaseTarget.phoneNumber}: the carrier released it, and it is removed.`
        : `${releaseTarget.phoneNumber}: the carrier still holds it${res.data.retryAfter ? ` until ${fmtDate(res.data.retryAfter)}` : ''}. The daily job keeps trying.`);
      setReleaseTarget(null);
      loadNumbers();
    } catch (err: any) {
      setReleaseError(err?.message || 'Could not release the number');
    } finally {
      setReleaseBusy(false);
    }
  }

  async function loadAlerts() {
    try {
      setLoading(true);
      setLoadError(null);
      const res = await adminFetch<{ success: boolean; data: any }>('/api/v2/admin/provisioning-alerts');
      if (res.success && res.data) {
        setAlertsData(res.data);
      }
    } catch (err: any) {
      setLoadError(err?.message || 'Failed to load provisioning alerts');
    } finally {
      setLoading(false);
    }
  }

  async function submitResolve(e: React.FormEvent) {
    e.preventDefault();
    if (!resolveTarget || !reasonOk(resolveReason)) return;
    setResolveBusy(true);
    setResolveError(null);
    try {
      if (resolveTarget.kind === 'order') {
        await adminFetch(`/api/v2/admin/orders/${resolveTarget.id}/resolve`, { method: 'POST', body: JSON.stringify({ resolution, reason: resolveReason.trim() }) });
      } else {
        await adminFetch(`/api/v2/admin/alerts/${resolveTarget.id}/resolve`, { method: 'POST', body: JSON.stringify({ reason: resolveReason.trim() }) });
      }
      setRetryMessage(`${resolveTarget.label} marked as resolved.`);
      setResolveTarget(null);
      loadAlerts();
    } catch (err: any) {
      setResolveError(err?.message || 'Could not resolve');
    } finally {
      setResolveBusy(false);
    }
  }

  useEffect(() => {
    if (activeTab === 'numbers') {
      loadNumbers();
      loadConnections(false); // tab count and the managed-numbers switch note
    } else if (activeTab === 'connections') {
      loadConnections(true);
    } else {
      loadAlerts();
    }
  }, [activeTab]); // eslint-disable-line react-hooks/exhaustive-deps

  const filterFn = (NUMBER_FILTERS.find(([k]) => k === numberFilter) || NUMBER_FILTERS[0])[2];
  const shownNumbers = numbers.filter(filterFn);
  const pendingCount = numbers.filter((n) => n.status === 'release_pending').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-black flex items-center gap-2">
            <Hash className="h-5 w-5 text-black" />
            <span>Phone Numbers & Provisioning</span>
          </h1>
          <p className="text-xs text-slate-600 mt-1">
            Every number on the platform: customers' own carrier accounts and Claritiy-managed numbers
          </p>
        </div>

        {/* Tab switch buttons */}
        <div className="flex flex-wrap items-center gap-2 bg-slate-100 border border-slate-200 p-1 rounded-xl">
          <button
            onClick={() => setActiveTab('numbers')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
              activeTab === 'numbers' ? 'bg-black text-slate-100 shadow-sm' : 'text-slate-600 hover:text-black'
            }`}
          >
            Numbers ({numbers.length})
          </button>
          <button
            onClick={() => setActiveTab('connections')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
              activeTab === 'connections' ? 'bg-black text-slate-100 shadow-sm' : 'text-slate-600 hover:text-black'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            Own carrier accounts ({connections.length})
          </button>
          <button
            onClick={() => setActiveTab('alerts')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
              activeTab === 'alerts' ? 'bg-amber-500 text-white shadow-sm' : 'text-slate-600 hover:text-amber-600'
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            Alerts / Failed Provisioning
            {alertsData.failedOrders.length > 0 && (
              <span className="bg-red-500 text-white text-[10px] px-1.5 py-0.2 rounded-full font-mono ml-1">
                {alertsData.failedOrders.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {retryMessage && (
        <div className="p-3 bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 text-xs rounded-xl flex items-center gap-2 font-mono">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{retryMessage}</span>
        </div>
      )}
      <ErrorNote message={loadError} />

      {managedNumbers !== null && activeTab !== 'alerts' && (
        <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-[11px] text-slate-700 flex items-start gap-2" data-testid="managed-numbers-note">
          <Info className="w-4 h-4 shrink-0 text-slate-500" />
          <span>
            {managedNumbers
              ? 'Claritiy-managed numbers are ON: customers can buy a number on Claritiy\'s carrier account (KYC on the KYC page) or connect their own carrier account.'
              : 'Claritiy-managed numbers are OFF (Control Panel): customers connect their own carrier account, rent numbers there and do KYC with that carrier. Older Claritiy numbers keep working until they are deleted.'}
          </span>
        </div>
      )}

      {activeTab === 'numbers' ? (
        <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {NUMBER_FILTERS.map(([key, label, fn]) => (
            <button
              key={key}
              onClick={() => setNumberFilter(key)}
              className={`px-3 py-1.5 rounded-xl text-xs border cursor-pointer ${numberFilter === key ? 'bg-black text-white border-black font-semibold' : 'bg-white text-slate-700 border-slate-200 hover:border-slate-400'}`}
            >
              {label} ({numbers.filter(fn).length})
            </button>
          ))}
        </div>
        {pendingCount > 0 && (
          <p className="text-[11px] text-orange-800 bg-orange-50 border border-orange-200 rounded-xl p-3">
            {pendingCount} deleted {pendingCount === 1 ? 'number is' : 'numbers are'} still held by the carrier (it keeps a number up to 15 days after its last call). They place and take no calls and are hidden from the customer; the daily job releases them as soon as the carrier allows.
          </p>
        )}
        <div className="bg-slate-100/60 border border-slate-200 rounded-2xl overflow-hidden shadow-xl">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-700">
              <thead className="bg-slate-50/80 text-[11px] uppercase tracking-wider text-slate-600 font-mono border-b border-slate-200">
                <tr>
                  <th className="px-5 py-3.5 font-semibold">Phone Number</th>
                  <th className="px-4 py-3.5 font-semibold">Source</th>
                  <th className="px-4 py-3.5 font-semibold">Status</th>
                  <th className="px-4 py-3.5 font-semibold">KYC Verification</th>
                  <th className="px-4 py-3.5 font-semibold">Assigned Customer</th>
                  <th className="px-4 py-3.5 font-semibold">Assigned Agent</th>
                  <th className="px-4 py-3.5 font-semibold">Added</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/60">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="text-center py-12 text-slate-500">
                      <div className="h-5 w-5 border-2 border-black/20 border-t-black rounded-full animate-spin mx-auto mb-2" />
                      <span>Loading phone numbers...</span>
                    </td>
                  </tr>
                ) : shownNumbers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="text-center py-12 text-slate-500">
                      {numbers.length === 0 ? 'No phone numbers on the platform.' : 'No numbers match this filter.'}
                    </td>
                  </tr>
                ) : (
                  shownNumbers.map((n) => (
                    <tr key={n.id} className="hover:bg-slate-200/40 transition-colors align-top" data-testid={`admin-number-${n.id}`}>
                      <td className="px-5 py-3.5 font-mono text-black font-semibold">
                        {n.phoneNumber}
                        {n.region && <div className="text-[10px] text-slate-500 font-sans font-normal">{n.region}</div>}
                      </td>
                      <td className="px-4 py-3.5 text-slate-700">
                        {n.source === 'byoc' ? (
                          <>
                            <span className="font-semibold">Own carrier account</span>
                            <div className="text-[10px] text-slate-500">
                              {carrierName(n.connection?.provider || n.telephonyProvider)}
                              {n.connection && ` · ${connStatusOf(n.connection.status).label}`}
                              {' · '}{n.inboundLinkedAt ? 'incoming calls linked' : 'incoming calls not linked yet'}
                            </div>
                          </>
                        ) : (
                          <>
                            <span className="font-semibold">Claritiy managed</span>
                            <div className="text-[10px] text-slate-500">{carrierName(n.telephonyProvider)} (Claritiy account)</div>
                          </>
                        )}
                      </td>
                      <td className="px-4 py-3.5 max-w-[260px]">
                        <span className={`text-[10px] px-2 py-0.5 rounded font-semibold border inline-block ${statusOf(n.status).cls}`}>
                          {statusOf(n.status).label}
                        </span>
                        {n.releasePending && (
                          <div className="text-[10px] text-slate-600 mt-1 space-y-0.5 break-words">
                            {n.releasePending.since && <div>Deleted {fmtDateTime(n.releasePending.since)}</div>}
                            {n.releasePending.reason && <div>Carrier: {n.releasePending.reason}</div>}
                            {n.releasePending.retryAfter && <div>Carrier allows release after {fmtDate(n.releasePending.retryAfter)}</div>}
                            {canResolve && n.source !== 'byoc' && (
                              <button
                                onClick={() => { setReleaseTarget(n); setReleaseReason(''); setReleaseError(null); }}
                                className="mt-1 px-2 py-0.5 bg-zinc-200 hover:bg-zinc-300 text-black rounded-md text-[10px] font-bold inline-flex items-center gap-1"
                              >
                                <RefreshCw className="w-3 h-3" /> Release again now
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        {n.source === 'byoc' ? (
                          // Own carrier account: the customer did KYC with that carrier; Claritiy KYC does not apply.
                          <span className="text-[10px] px-2 py-0.5 rounded font-mono uppercase font-semibold inline-flex items-center gap-1 bg-zinc-100 text-zinc-600 border border-zinc-200" data-testid="number-kyc-own-carrier" title="KYC done with their own carrier account">
                            <CheckCircle2 className="h-3 w-3" />
                            <span>own carrier</span>
                          </span>
                        ) : (
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded font-mono uppercase font-semibold inline-flex items-center gap-1 ${
                            n.kycStatus === 'verified'
                              ? 'bg-emerald-500/10 text-emerald-600 border border-emerald-500/20'
                              : n.kycStatus === 'pending'
                              ? 'bg-amber-500/10 text-amber-600 border border-amber-500/20'
                              : 'bg-red-500/10 text-red-600 border border-red-500/20'
                          }`}
                        >
                          {n.kycStatus === 'verified' && <CheckCircle2 className="h-3 w-3" />}
                          {n.kycStatus === 'pending' && <Clock className="h-3 w-3" />}
                          {n.kycStatus === 'failed' && <AlertCircle className="h-3 w-3" />}
                          <span>{n.kycStatus}</span>
                        </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <button
                          type="button"
                          onClick={() => n.userId && onSelectCustomer?.(n.userId)}
                          className={`text-left text-black font-medium block ${
                            onSelectCustomer && n.userId ? 'cursor-pointer hover:text-black hover:underline' : ''
                          }`}
                        >
                          {n.user?.fullName || 'User'}
                        </button>
                        <div className="text-[11px] text-slate-600 font-mono">{n.user?.email}</div>
                      </td>
                      <td className="px-4 py-3.5 text-slate-700">
                        {n.agent?.name || 'Unassigned'}
                      </td>
                      <td className="px-4 py-3.5 font-mono text-[11px] text-slate-600">
                        {fmtDate(n.purchasedAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
        </div>
      ) : activeTab === 'connections' ? (
        <div className="bg-slate-100/60 border border-slate-200 rounded-2xl overflow-hidden shadow-xl">
          <div className="p-4 bg-slate-50/80 border-b border-slate-200 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-black">Customers' own carrier accounts</h2>
              <p className="text-[11px] text-slate-600 mt-0.5">The customer's carrier bills them for numbers and call minutes. Health and balance are checked every few minutes by the server; keys stay encrypted and are never shown.</p>
            </div>
            <button onClick={() => loadConnections(true)} className="text-xs text-slate-600 hover:text-black flex items-center gap-1 font-mono shrink-0">
              <RefreshCw className="h-3 w-3" /> Refresh
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-700">
              <thead className="bg-slate-50/40 text-[11px] uppercase tracking-wider text-slate-600 font-mono border-b border-slate-200">
                <tr>
                  <th className="px-5 py-3 font-semibold">Customer</th>
                  <th className="px-4 py-3 font-semibold">Carrier</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 font-semibold">Last health check</th>
                  <th className="px-4 py-3 font-semibold">Balance</th>
                  <th className="px-4 py-3 font-semibold">Numbers</th>
                  <th className="px-4 py-3 font-semibold">Connected</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/60">
                {loading ? (
                  <tr><td colSpan={7} className="text-center py-12 text-slate-500">Loading carrier accounts...</td></tr>
                ) : connections.length === 0 ? (
                  <tr><td colSpan={7} className="text-center py-10 text-slate-500">No customer has connected their own carrier account yet.</td></tr>
                ) : (
                  connections.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-200/40 transition-colors align-top" data-testid={`admin-connection-${c.id}`}>
                      <td className="px-5 py-3">
                        <button type="button" onClick={() => c.user && onSelectCustomer?.(c.user.id)} className="text-black font-medium hover:underline text-left block">
                          {c.user?.fullName || 'User'}
                        </button>
                        <span className="text-[11px] text-slate-600 font-mono">{c.user?.email}</span>
                      </td>
                      <td className="px-4 py-3">
                        <span className="font-semibold">{carrierName(c.provider)}</span>
                        <div className="text-[10px] text-slate-500 font-mono">Auth ID {c.authIdMasked}</div>
                      </td>
                      <td className="px-4 py-3 max-w-[240px]">
                        <span className={`text-[10px] px-2 py-0.5 rounded font-semibold border inline-block ${connStatusOf(c.status).cls}`}>{connStatusOf(c.status).label}</span>
                        {!c.inboundApplicationReady && c.status === 'active' && <div className="text-[10px] text-amber-700 mt-1">Incoming-call setup not finished on their account</div>}
                        {c.lastHealthError && <div className="text-[10px] text-red-700 mt-1 break-words">{c.lastHealthError}</div>}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-600">{c.lastHealthAt ? fmtDateTime(c.lastHealthAt) : 'Not yet'}</td>
                      <td className="px-4 py-3 font-mono text-[11px]">
                        {c.lastBalance !== null ? `${c.lastBalance.toFixed(2)} ${c.balanceCurrency || ''}` : '—'}
                        {c.lowBalanceAt && <div className="text-[10px] text-amber-700 font-sans">Low balance since {fmtDate(c.lowBalanceAt)}</div>}
                      </td>
                      <td className="px-4 py-3 text-[11px]">
                        {c.numbers}
                        {c.numbers > 0 && <div className="text-[10px] text-slate-500">{c.numbersInboundReady} with incoming calls linked</div>}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-600">
                        {c.revokedAt ? `Disconnected ${fmtDate(c.revokedAt)}` : fmtDate(c.connectedAt || c.createdAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Failed Phone Number Orders */}
          <div className="bg-slate-100/60 border border-slate-200 rounded-2xl overflow-hidden shadow-xl">
            <div className="p-4 bg-slate-50/80 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-bold text-black flex items-center gap-2">
                <AlertCircle className="h-4 w-4 text-red-600" />
                <span>Failed Phone Number Orders ({alertsData.failedOrders.length})</span>
              </h2>
              <button
                onClick={loadAlerts}
                className="text-xs text-slate-600 hover:text-black flex items-center gap-1 font-mono"
              >
                <RefreshCw className="h-3 w-3" /> Refresh
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-700">
                <thead className="bg-slate-50/40 text-[11px] uppercase tracking-wider text-slate-600 font-mono border-b border-slate-200">
                  <tr>
                    <th className="px-5 py-3 font-semibold">Order / Reference</th>
                    <th className="px-4 py-3 font-semibold">Customer</th>
                    <th className="px-4 py-3 font-semibold">Target Number</th>
                    <th className="px-4 py-3 font-semibold">Status</th>
                    <th className="px-4 py-3 font-semibold">Failure Reason</th>
                    <th className="px-4 py-3 font-semibold">Date</th>
                    <th className="px-4 py-3 font-semibold">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/60">
                  {alertsData.failedOrders.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="text-center py-8 text-slate-500 font-mono">
                        No failed orders found. All provisioning flows executing cleanly.
                      </td>
                    </tr>
                  ) : (
                    alertsData.failedOrders.map((o) => (
                      <tr key={o.id} className="hover:bg-slate-200/40 transition-colors">
                        <td className="px-5 py-3 font-mono text-black text-[11px]">
                          {o.id.slice(0, 13)}...
                        </td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => o.userId && onSelectCustomer?.(o.userId)}
                            className="text-black hover:underline block text-left"
                          >
                            {o.user?.fullName || 'User'}
                          </button>
                          <span className="text-[11px] text-slate-600 font-mono">{o.user?.email}</span>
                        </td>
                        <td className="px-4 py-3 font-mono text-black">
                          {o.selectedNumber}
                        </td>
                        <td className="px-4 py-3">
                          <span className="text-[10px] px-2 py-0.5 rounded font-mono uppercase bg-red-500/10 text-red-600 border border-red-500/20 font-semibold">
                            {o.orderStatus}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-red-700 max-w-xs truncate" title={o.failureReason}>
                          {o.failureReason || 'Operational provider error'}
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-slate-600">
                          {fmtDateTime(o.createdAt)}
                        </td>
                        <td className="px-4 py-3">
                          {canResolve ? (
                            <button
                              onClick={() => { setResolveTarget({ kind: 'order', id: o.id, label: `Order ${o.id.slice(0, 8)}` }); setResolution('refunded'); setResolveReason(''); setResolveError(null); }}
                              className="px-2.5 py-1 bg-zinc-200 hover:bg-zinc-300 text-black rounded-lg text-xs font-bold transition-all flex items-center gap-1"
                              title="After you have refunded the customer or assigned the number by hand in the carrier console"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              Mark resolved
                            </button>
                          ) : <span className="text-[10px] text-zinc-500">—</span>}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Open internal alerts (e.g. a number bought but not assigned) */}
          <div className="bg-slate-100/60 border border-slate-200 rounded-2xl overflow-hidden shadow-xl">
            <div className="p-4 bg-slate-50/80 border-b border-slate-200">
              <h2 className="text-sm font-bold text-black flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-red-600" />
                <span>Open provisioning alerts ({alertsData.systemAlerts.length})</span>
              </h2>
              <p className="text-[11px] text-slate-600 mt-1">Fix these in the carrier console (or refund), then mark them handled.</p>
            </div>
            <div className="divide-y divide-slate-200/60">
              {alertsData.systemAlerts.length === 0 ? (
                <p className="text-center py-8 text-slate-500 font-mono text-xs">No open alerts.</p>
              ) : (
                alertsData.systemAlerts.map((a) => (
                  <div key={a.id} className="p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="text-black font-semibold">{a.title}</p>
                      <p className="text-red-700 break-words mt-0.5">{a.message}</p>
                      <p className="text-[10px] text-slate-500 font-mono mt-1">{fmtDateTime(a.createdAt)}</p>
                    </div>
                    {canResolve && (
                      <button
                        onClick={() => { setResolveTarget({ kind: 'alert', id: a.id, label: 'Alert' }); setResolveReason(''); setResolveError(null); }}
                        className="px-2.5 py-1 bg-zinc-200 hover:bg-zinc-300 text-black rounded-lg text-xs font-bold shrink-0 self-start"
                      >
                        Mark handled
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* KYC-Verified Users with No Phone Number. Only in the managed-number flow: with it off, a
              customer cannot buy a Claritiy number, so this list has no action to take. */}
          {alertsData.managedNumbers === false ? (
            <p className="p-4 bg-slate-50 border border-slate-200 rounded-2xl text-[11px] text-slate-600" data-testid="kyc-no-number-hidden">
              Claritiy-managed numbers are OFF: customers get numbers by connecting their own carrier account (KYC done with that carrier), so there is no "KYC verified, no number" list to act on.
            </p>
          ) : (
          <div className="bg-slate-100/60 border border-slate-200 rounded-2xl overflow-hidden shadow-xl">
            <div className="p-4 bg-slate-50/80 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-bold text-black flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-amber-600" />
                <span>KYC-Verified Customers With No Phone Number (&gt;15 min) ({alertsData.verifiedUsersWithoutNumber.length})</span>
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-700">
                <thead className="bg-slate-50/40 text-[11px] uppercase tracking-wider text-slate-600 font-mono border-b border-slate-200">
                  <tr>
                    <th className="px-5 py-3 font-semibold">Customer</th>
                    <th className="px-4 py-3 font-semibold">Email</th>
                    <th className="px-4 py-3 font-semibold">KYC Verified At</th>
                    <th className="px-4 py-3 font-semibold">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/60">
                  {alertsData.verifiedUsersWithoutNumber.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="text-center py-8 text-slate-500 font-mono">
                        No verified customers waiting for phone number assignment.
                      </td>
                    </tr>
                  ) : (
                    alertsData.verifiedUsersWithoutNumber.map((u) => (
                      <tr key={u.userId} className="hover:bg-slate-200/40 transition-colors">
                        <td className="px-5 py-3 text-black font-medium">
                          {u.fullName || 'User'}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-700">
                          {u.email}
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-slate-600">
                          {fmtDateTime(u.verifiedAt)}
                        </td>
                        <td className="px-4 py-3">
                          <button
                            onClick={() => onSelectCustomer?.(u.userId)}
                            className="px-2.5 py-1 bg-slate-200 hover:bg-slate-300 text-black rounded-lg text-xs font-bold transition-all flex items-center gap-1 font-mono"
                          >
                            <span>Inspect Customer</span>
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
          )}
        </div>
      )}

      <Dialog
        open={resolveTarget !== null}
        onClose={() => { if (!resolveBusy) setResolveTarget(null); }}
        title={resolveTarget?.kind === 'order' ? 'Mark this order as resolved' : 'Mark this alert as handled'}
        description={resolveTarget?.kind === 'order'
          ? 'Use this only after the customer was refunded (Payments page) or the number was assigned by hand in the carrier console. It does not buy or retry anything.'
          : 'Removes it from the open alerts list. The record stays in the audit log.'}
      >
        <ErrorNote message={resolveError} />
        <form onSubmit={submitResolve} className="space-y-4">
          {resolveTarget?.kind === 'order' && (
            <div>
              <label className={labelClass}>What was done</label>
              <select value={resolution} onChange={(e) => setResolution(e.target.value)} className={fieldClass}>
                <option value="refunded">Customer refunded</option>
                <option value="assigned_manually">Number assigned by hand in the carrier console</option>
                <option value="other">Other (explain below)</option>
              </select>
            </div>
          )}
          <ReasonField value={resolveReason} onChange={setResolveReason} />
          <div className="flex justify-end gap-2">
            <button type="button" className={secondaryBtn} onClick={() => setResolveTarget(null)} disabled={resolveBusy}>Cancel</button>
            <button type="submit" className={primaryBtn} disabled={resolveBusy || !reasonOk(resolveReason)}>{resolveBusy ? 'Saving…' : 'Confirm'}</button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={releaseTarget !== null}
        onClose={() => { if (!releaseBusy) setReleaseTarget(null); }}
        title={`Release ${releaseTarget?.phoneNumber || 'this number'} again now`}
        description="Asks the carrier to release this deleted number right away (the daily job also keeps trying). If the carrier releases it, it is removed for good and cannot be recovered. The action is recorded in the audit log."
      >
        <ErrorNote message={releaseError} />
        <form onSubmit={submitRelease} className="space-y-4">
          <ReasonField value={releaseReason} onChange={setReleaseReason} placeholder="e.g. carrier cool-off date has passed" />
          <div className="flex justify-end gap-2">
            <button type="button" className={secondaryBtn} onClick={() => setReleaseTarget(null)} disabled={releaseBusy}>Cancel</button>
            <button type="submit" className={primaryBtn} disabled={releaseBusy || !reasonOk(releaseReason)}>{releaseBusy ? 'Asking the carrier…' : 'Release now'}</button>
          </div>
        </form>
      </Dialog>
    </div>
  );
};
