import React, { useEffect, useState } from 'react';
import { adminFetch, newRequestKey } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { fmtDate, fmtDateTime, inr, tierLabel } from '../lib/format';
import { CustomerPlanControls } from '../components/CustomerPlanControls';
import { AccountDetailsDialog } from '../components/AccountDetailsDialog';
import { RefundDialog, RefundTarget } from '../components/RefundDialog';
import { OpenAsCustomer } from '../components/OpenAsCustomer';
import { DeleteCustomer } from '../components/DeleteCustomer';
import { Dialog, ErrorNote, ReasonField, reasonOk, fieldClass, labelClass, primaryBtn, secondaryBtn } from '../components/Dialog';

/** Must match SUSPENSION_CATEGORIES on the server (routes/adminRoutes.ts). */
const SUSPENSION_CATEGORIES: Array<[string, string]> = [
  ['payment_fraud', 'Payment fraud'],
  ['telecom_abuse', 'Spam / telecom abuse'],
  ['suspicious_traffic', 'Suspicious traffic'],
  ['non_compliance', 'KYC / regulatory non-compliance'],
  ['illegal_activity', 'Illegal activity'],
  ['requested_by_user', 'Requested by the customer'],
  ['other', 'Other (explain in the reason)'],
];
import {
  Phone,
  Pencil,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Plus,
  Minus,
  ArrowLeft,
  Key,
  LogOut,
  AlertCircle,
  MessageSquare,
  Clock,
  Bot,
  Megaphone,
  FileText,
  ShieldCheck,
} from 'lucide-react';

interface CustomerDetailProps {
  customerId: string;
  onBack: () => void;
}

export const CustomerDetail: React.FC<CustomerDetailProps> = ({ customerId, onBack }) => {
  const { staff, hasPermission } = useAuth();
  const [customer, setCustomer] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'overview' | 'agents' | 'campaigns' | 'calls' | 'payments' | 'ledger' | 'notes'>('overview');

  // Sub-resources
  const [ledgerEntries, setLedgerEntries] = useState<any[]>([]);
  const [calls, setCalls] = useState<any[]>([]);
  const [agents, setAgents] = useState<any[]>([]);
  const [campaigns, setCampaigns] = useState<any[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [notes, setNotes] = useState<any[]>([]);
  const [followUps, setFollowUps] = useState<any[]>([]);
  const [tabLoading, setTabLoading] = useState(false);

  // Modals state
  const [actionModal, setActionModal] = useState<'grant' | 'deduct' | 'suspend' | 'restrict' | 'restore' | 'forceLogout' | 'revokeKeys' | null>(null);
  const [modalInput, setModalInput] = useState({
    minutes: 60,
    reason: '',
    category: 'payment_fraud',
    allowNegative: false,
    noteText: '',
  });
  const [modalLoading, setModalLoading] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  // One key per dialog opening: the server applies a grant/deduct with the same key only once.
  const [requestKey, setRequestKey] = useState(newRequestKey());
  const [tabError, setTabError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refundTarget, setRefundTarget] = useState<RefundTarget | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [profileInput, setProfileInput] = useState({ riskLevel: 'none', riskNote: '', tags: '', reason: '' });
  const [profileError, setProfileError] = useState<string | null>(null);
  const [followUpInput, setFollowUpInput] = useState({ note: '', dueAt: '' });

  useEffect(() => {
    if (actionModal) {
      setRequestKey(newRequestKey());
      setModalError(null);
    }
  }, [actionModal]);

  const fetchCustomer = async () => {
    try {
      // Full-page spinner only for the first load; a refresh after an action keeps the page (and
      // any open dialog with its success message) on screen.
      if (!customer) setLoading(true);
      setError(null);
      const res = await adminFetch<{ success: boolean; data: any }>(`/api/v2/admin/customers/${customerId}`);
      if (res.success) {
        setCustomer(res.data);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load customer profile');
    } finally {
      setLoading(false);
    }
  };

  const loadTabData = async () => {
    try {
      setTabLoading(true);
      setTabError(null);
      if (activeTab === 'ledger') {
        const res = await adminFetch<{ success: boolean; data: any[] }>(`/api/v2/admin/customers/${customerId}/ledger`);
        if (res.success) setLedgerEntries(res.data);
      } else if (activeTab === 'calls') {
        const res = await adminFetch<{ success: boolean; data: any[] }>(`/api/v2/admin/customers/${customerId}/calls`);
        if (res.success) setCalls(res.data);
      } else if (activeTab === 'agents') {
        const res = await adminFetch<{ success: boolean; data: any[] }>(`/api/v2/admin/customers/${customerId}/agents`);
        if (res.success) setAgents(res.data);
      } else if (activeTab === 'campaigns') {
        const res = await adminFetch<{ success: boolean; data: any[] }>(`/api/v2/admin/customers/${customerId}/campaigns`);
        if (res.success) setCampaigns(res.data);
      } else if (activeTab === 'payments') {
        const res = await adminFetch<{ success: boolean; data: any[] }>(`/api/v2/admin/customers/${customerId}/payments`);
        if (res.success) setPayments(res.data);
      } else if (activeTab === 'notes') {
        const [nRes, fRes] = await Promise.all([
          adminFetch<{ success: boolean; data: any[] }>(`/api/v2/admin/customers/${customerId}/notes`),
          adminFetch<{ success: boolean; data: any[] }>(`/api/v2/admin/customers/${customerId}/follow-ups`),
        ]);
        if (nRes.success) setNotes(nRes.data);
        if (fRes.success) setFollowUps(fRes.data);
      }
    } catch (err: any) {
      // Shown on the page: an empty table must never stand in for "could not load".
      setTabError(err?.message || 'Could not load this tab');
    } finally {
      setTabLoading(false);
    }
  };

  useEffect(() => {
    // Another customer opened: never show the previous one while the new one loads.
    setCustomer(null);
    setLoading(true);
    fetchCustomer();
  }, [customerId]);

  useEffect(() => {
    if (customer) loadTabData();
  }, [activeTab, customer]);

  const handleActionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionModal) return;

    try {
      setModalLoading(true);
      setModalError(null);

      if (actionModal === 'grant') {
        await adminFetch(`/api/v2/admin/customers/${customerId}/minutes/grant`, {
          method: 'POST',
          body: JSON.stringify({
            minutes: Number(modalInput.minutes),
            reason: modalInput.reason.trim(),
            idempotencyKey: requestKey,
          }),
        });
        setNotice(`${modalInput.minutes} minutes granted.`);
      } else if (actionModal === 'deduct') {
        await adminFetch(`/api/v2/admin/customers/${customerId}/minutes/deduct`, {
          method: 'POST',
          body: JSON.stringify({
            minutes: Number(modalInput.minutes),
            reason: modalInput.reason.trim(),
            allowNegative: modalInput.allowNegative,
            idempotencyKey: requestKey,
          }),
        });
        setNotice(`${modalInput.minutes} minutes deducted.`);
      } else if (actionModal === 'forceLogout') {
        await adminFetch(`/api/v2/admin/customers/${customerId}/force-logout`, {
          method: 'POST',
          body: JSON.stringify({ reason: modalInput.reason.trim() }),
        });
        setNotice('All of this customer\'s sessions were signed out. They can sign in again.');
      } else if (actionModal === 'revokeKeys') {
        const res = await adminFetch<{ revokedCount: number }>(`/api/v2/admin/customers/${customerId}/revoke-api-keys`, {
          method: 'POST',
          body: JSON.stringify({ reason: modalInput.reason.trim() }),
        });
        setNotice(`Revoked ${res.revokedCount || 0} API key(s).`);
      } else if (actionModal === 'suspend') {
        await adminFetch(`/api/v2/admin/customers/${customerId}/suspend`, {
          method: 'POST',
          body: JSON.stringify({
            category: modalInput.category,
            reason: modalInput.reason.trim(),
          }),
        });
      } else if (actionModal === 'restrict') {
        await adminFetch(`/api/v2/admin/customers/${customerId}/restrict`, {
          method: 'POST',
          body: JSON.stringify({
            reason: modalInput.reason.trim(),
          }),
        });
      } else if (actionModal === 'restore') {
        await adminFetch(`/api/v2/admin/customers/${customerId}/restore`, {
          method: 'POST',
          body: JSON.stringify({
            reason: modalInput.reason.trim(),
          }),
        });
      }

      if (actionModal === 'suspend') setNotice('Account suspended.');
      if (actionModal === 'restrict') setNotice('Account restricted.');
      if (actionModal === 'restore') setNotice('Account restored.');
      setActionModal(null);
      await fetchCustomer();
      if (activeTab === 'ledger') loadTabData();
    } catch (err: any) {
      setModalError(err.message || 'Operation failed');
    } finally {
      setModalLoading(false);
    }
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalInput.noteText.trim()) return;
    try {
      setModalLoading(true);
      setTabError(null);
      await adminFetch(`/api/v2/admin/customers/${customerId}/notes`, {
        method: 'POST',
        body: JSON.stringify({ body: modalInput.noteText.trim() }),
      });
      setModalInput({ ...modalInput, noteText: '' });
      await loadTabData();
    } catch (err: any) {
      setTabError(err.message || 'Failed to add note');
    } finally {
      setModalLoading(false);
    }
  };

  const handleAddFollowUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!followUpInput.note.trim() || !followUpInput.dueAt) return;
    try {
      setModalLoading(true);
      setTabError(null);
      // The date input is a calendar day; due at 10:00 IST that day.
      const dueAt = new Date(`${followUpInput.dueAt}T10:00:00+05:30`).toISOString();
      await adminFetch(`/api/v2/admin/customers/${customerId}/follow-ups`, {
        method: 'POST',
        body: JSON.stringify({ note: followUpInput.note.trim(), dueAt }),
      });
      setFollowUpInput({ note: '', dueAt: '' });
      await loadTabData();
    } catch (err: any) {
      setTabError(err.message || 'Failed to schedule the follow-up');
    } finally {
      setModalLoading(false);
    }
  };

  const handleFollowUpDone = async (followUpId: string) => {
    try {
      setTabError(null);
      await adminFetch(`/api/v2/admin/customers/${customerId}/follow-ups/${followUpId}/done`, { method: 'POST' });
      await loadTabData();
    } catch (err: any) {
      setTabError(err.message || 'Failed to update the follow-up');
    }
  };

  const openProfile = () => {
    const p = customer?.adminProfile;
    setProfileInput({ riskLevel: p?.riskLevel || 'none', riskNote: p?.riskNote || '', tags: (p?.tags || []).join(', '), reason: '' });
    setProfileError(null);
    setProfileOpen(true);
  };

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reasonOk(profileInput.reason)) return;
    try {
      setModalLoading(true);
      setProfileError(null);
      const tags = profileInput.tags.split(',').map((t) => t.trim()).filter(Boolean);
      await adminFetch(`/api/v2/admin/customers/${customerId}/profile`, {
        method: 'PATCH',
        body: JSON.stringify({ riskLevel: profileInput.riskLevel, riskNote: profileInput.riskNote.trim() || null, tags, reason: profileInput.reason.trim() }),
      });
      setProfileOpen(false);
      setNotice('Risk and tags saved.');
      await fetchCustomer();
    } catch (err: any) {
      setProfileError(err.message || 'Failed to save');
    } finally {
      setModalLoading(false);
    }
  };

  // Asks the carrier for this customer's KYC result now (it never approves anything by itself).
  const [kycChecking, setKycChecking] = useState(false);
  const handleKycRecheck = async () => {
    try {
      setKycChecking(true);
      setTabError(null);
      const res = await adminFetch<{ data: { before: string; after: string; changed: boolean } }>(`/api/v2/admin/customers/${customerId}/kyc/recheck`, { method: 'POST', body: JSON.stringify({}) });
      const told = res.data.after === 'verified' || res.data.after === 'failed' ? ' The customer was notified.' : '';
      setNotice(res.data.changed ? `Carrier KYC is now "${res.data.after}" (was "${res.data.before}").${told}` : `No change from the carrier (still "${res.data.after}").`);
      await fetchCustomer();
    } catch (err: any) {
      setTabError(err?.message || 'KYC re-check failed');
    } finally {
      setKycChecking(false);
    }
  };

  const handleForceLogout = () => {
    setModalInput({ ...modalInput, reason: '' });
    setActionModal('forceLogout');
  };

  const handleRevokeKeys = () => {
    setModalInput({ ...modalInput, reason: '' });
    setActionModal('revokeKeys');
  };

  if (loading) {
    return (
      <div className="py-20 text-center text-zinc-500 font-sans">
        <div className="h-6 w-6 border-2 border-black/20 border-t-black rounded-full animate-spin mx-auto mb-3" />
        <p className="text-sm">Loading Customer 360 profile...</p>
      </div>
    );
  }

  if (error || !customer) {
    return (
      <div className="p-8 text-center bg-zinc-50 border border-zinc-200 rounded-2xl font-sans">
        <AlertTriangle className="h-8 w-8 text-red-600 mx-auto mb-3" />
        <h2 className="text-base font-semibold text-black">Customer Not Found</h2>
        <p className="text-xs text-zinc-600 mt-1">{error || 'Could not locate customer with the requested ID.'}</p>
        <button
          onClick={onBack}
          className="mt-4 px-4 py-2 bg-zinc-200 hover:bg-zinc-300 text-black rounded-xl text-xs font-medium cursor-pointer"
        >
          Return to Directory
        </button>
      </div>
    );
  }

  const minutesRemaining = Math.round((customer.minutesRemainingSeconds || 0) / 60);

  // Check for stale in-progress calls
  const staleCallsCount = calls.filter((c) => {
    if (c.status !== 'in_progress' && c.status !== 'ringing') return false;
    const createdAt = new Date(c.createdAt).getTime();
    return Date.now() - createdAt > 2 * 60 * 60 * 1000; // > 2 hours
  }).length;

  return (
    <div className="space-y-6 font-sans">
      {/* Top Bar with Back Button */}
      <div className="flex items-center justify-between">
        <button
          onClick={onBack}
          className="inline-flex items-center gap-2 text-xs font-medium text-zinc-600 hover:text-black transition-colors cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Customers</span>
        </button>
        <span className="text-[11px] font-mono text-zinc-500">ID: {customer.id}</span>
      </div>

      {/* Customer 360 Hero Card */}
      <div className="bg-zinc-50 border border-zinc-200 rounded-2xl p-6 shadow-2xl relative overflow-hidden">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="flex items-start gap-4">
            <div className="h-14 w-14 rounded-2xl bg-zinc-100 border border-zinc-200 flex items-center justify-center text-black font-bold text-xl shrink-0">
              {customer.fullName ? customer.fullName[0].toUpperCase() : 'U'}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="text-xl font-bold text-black tracking-tight">
                  {customer.fullName || 'Anonymous Customer'}
                </h1>
                <span
                  className={`text-[10px] px-2.5 py-0.5 rounded-full font-mono uppercase font-semibold border ${
                    customer.accountStatus === 'active'
                      ? 'bg-emerald-50/60 text-emerald-600 border-emerald-200/60'
                      : customer.accountStatus === 'restricted'
                      ? 'bg-amber-50/60 text-amber-600 border-amber-200/60'
                      : 'bg-red-50/80 text-red-700 border-red-200 font-bold'
                  }`}
                >
                  {customer.accountStatus}
                </span>
                <span className="text-[10px] px-2.5 py-0.5 rounded-full font-mono uppercase font-semibold bg-zinc-100 text-zinc-700 border border-zinc-200">
                  PLAN: {tierLabel(customer.accountType)}
                </span>
                {customer.planExpiresAt && (
                  <span className={`text-[10px] px-2.5 py-0.5 rounded-full font-mono uppercase font-semibold border ${new Date(customer.planExpiresAt).getTime() < Date.now() ? 'bg-red-50/60 text-red-700 border-red-200/60' : 'bg-zinc-100 text-zinc-700 border-zinc-200'}`}>
                    {new Date(customer.planExpiresAt).getTime() < Date.now() ? 'ENDED' : 'ENDS'} {fmtDate(customer.planExpiresAt)}
                  </span>
                )}
                {customer.adminProfile?.riskLevel && customer.adminProfile.riskLevel !== 'none' && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full font-mono uppercase font-semibold bg-red-50/60 text-red-600 border border-red-200/60">
                    RISK: {customer.adminProfile.riskLevel}
                  </span>
                )}
              </div>
              <p className="text-xs text-zinc-600 font-mono mt-1 break-all">{customer.email}</p>
              {customer.contactNumber && (
                <p className="text-xs text-zinc-600 flex items-center gap-1.5 mt-0.5">
                  <Phone className="h-3 w-3 text-zinc-500" />
                  <span>{customer.contactNumber}</span>
                </p>
              )}
              {customer.companyGstin && (
                <p className="text-[11px] text-zinc-500 font-mono mt-0.5">GSTIN {customer.companyGstin}</p>
              )}
              {hasPermission('customers:edit') && (
                <button
                  type="button"
                  onClick={() => setAccountOpen(true)}
                  className="mt-1.5 text-[11px] text-zinc-600 hover:text-black inline-flex items-center gap-1 cursor-pointer"
                >
                  <Pencil className="h-3 w-3" /> Edit account details
                </button>
              )}
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            {hasPermission('minutes:grant') && (
              <button
                onClick={() => {
                  setModalInput({ ...modalInput, minutes: 60, reason: '' });
                  setActionModal('grant');
                }}
                className="px-3 py-2 bg-black hover:bg-zinc-800 text-white font-semibold rounded-xl text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-sm"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Grant Minutes</span>
              </button>
            )}

            {hasPermission('minutes:deduct') && (
              <button
                onClick={() => {
                  setModalInput({ ...modalInput, minutes: 30, reason: '', allowNegative: false });
                  setActionModal('deduct');
                }}
                className="px-3 py-2 bg-zinc-100 hover:bg-zinc-200 text-zinc-800 rounded-xl text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer border border-zinc-200"
              >
                <Minus className="h-3.5 w-3.5" />
                <span>Deduct</span>
              </button>
            )}

            {customer.accountStatus === 'suspended' ? (
              hasPermission('customers:restore') && (
                <button
                  onClick={() => {
                    setModalInput({ ...modalInput, reason: '' });
                    setActionModal('restore');
                  }}
                  className="px-3 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Restore Account</span>
                </button>
              )
            ) : (
              <>
                {hasPermission('customers:restrict') && customer.accountStatus !== 'restricted' && (
                  <button
                    onClick={() => {
                      setModalInput({ ...modalInput, reason: '' });
                      setActionModal('restrict');
                    }}
                    className="px-3 py-2 bg-amber-600/20 hover:bg-amber-600/30 text-amber-700 border border-amber-500/30 rounded-xl text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                    <span>Restrict</span>
                  </button>
                )}

                {hasPermission('customers:suspend') && (
                  <button
                    onClick={() => {
                      setModalInput({ ...modalInput, reason: '', category: 'payment_fraud' });
                      setActionModal('suspend');
                    }}
                    className="px-3 py-2 bg-red-600 hover:bg-red-500 text-white rounded-xl text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    <span>Suspend</span>
                  </button>
                )}
              </>
            )}

            {hasPermission('customers:open_dashboard') && (
              <OpenAsCustomer customerId={customer.id} customerEmail={customer.email} />
            )}

            {hasPermission('security:force_logout') && (
              <button
                onClick={handleForceLogout}
                title="Terminate sessions"
                className="p-2 bg-zinc-100 hover:bg-zinc-200 text-zinc-700 rounded-xl text-xs cursor-pointer border border-zinc-200"
              >
                <LogOut className="h-4 w-4" />
              </button>
            )}

            {hasPermission('security:revoke_keys') && (
              <button
                onClick={handleRevokeKeys}
                title="Revoke API Keys"
                className="p-2 bg-zinc-100 hover:bg-zinc-200 text-zinc-700 rounded-xl text-xs cursor-pointer border border-zinc-200"
              >
                <Key className="h-4 w-4" />
              </button>
            )}

            {hasPermission('customers:delete') && (
              <DeleteCustomer customerId={customer.id} onDeleted={onBack} />
            )}
          </div>
        </div>

        {/* Plan actions */}
        <div className="mt-5">
          <CustomerPlanControls customerId={customer.id} planExpiresAt={customer.planExpiresAt} onChanged={() => { fetchCustomer(); if (activeTab === 'ledger') loadTabData(); }} />
        </div>

        {/* Balance Metric Bar */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-6 pt-6 border-t border-zinc-200">
          <div className="bg-white/60 border border-zinc-200/80 rounded-xl p-3.5">
            <span className="text-[11px] font-mono uppercase text-zinc-600">Available Minutes</span>
            <div className="text-xl font-bold font-mono text-emerald-600 mt-1">
              {minutesRemaining} <span className="text-xs text-zinc-600 font-sans">mins</span>
            </div>
            <span className="text-[10px] text-zinc-500 font-mono">
              ({customer.minutesRemainingSeconds || 0} seconds)
            </span>
          </div>

          <div className="bg-white/60 border border-zinc-200/80 rounded-xl p-3.5">
            <span className="text-[11px] font-mono uppercase text-zinc-600">Total Minutes Consumed</span>
            <div className="text-xl font-bold font-mono text-zinc-800 mt-1">
              {customer.totalMinutesConsumed?.toFixed(1) || 0} <span className="text-xs text-zinc-600 font-sans">mins</span>
            </div>
            <span className="text-[10px] text-zinc-500 font-mono">Across all agents</span>
          </div>

          <div className="bg-white/60 border border-zinc-200/80 rounded-xl p-3.5">
            <span className="text-[11px] font-mono uppercase text-zinc-600">Legacy Credits</span>
            <div className="text-xl font-bold font-mono text-zinc-700 mt-1">
              ₹{(customer.billingBalance || 0).toFixed(2)}
            </div>
            <span className="text-[9px] text-amber-600/80 font-mono uppercase">Read-only legacy metric</span>
          </div>

          <div className="bg-white/60 border border-zinc-200/80 rounded-xl p-3.5">
            <span className="text-[11px] font-mono uppercase text-zinc-600">Total Spent</span>
            <div className="text-xl font-bold font-mono text-black mt-1">
              {inr(customer.stats?.totalSpentInr)}
            </div>
            <span className="text-[10px] text-zinc-500 font-mono">{customer.stats?.callsCount || 0} total calls</span>
          </div>
        </div>
      </div>

      {notice && (
        <div role="status" className="p-3 rounded-xl bg-emerald-50/40 border border-emerald-500/20 text-emerald-700 text-xs flex items-center justify-between gap-3">
          <span className="break-words">{notice}</span>
          <button onClick={() => setNotice(null)} className="text-emerald-600 hover:text-black cursor-pointer shrink-0">Dismiss</button>
        </div>
      )}

      {tabError && (
        <div role="alert" className="p-3 rounded-xl bg-red-50/40 border border-red-500/20 text-red-700 text-xs flex items-center justify-between gap-3">
          <span className="break-words">{tabError}</span>
          <button onClick={() => loadTabData()} className="text-red-700 hover:text-black underline cursor-pointer shrink-0">Retry</button>
        </div>
      )}

      {/* Stale Calls Alert if any */}
      {staleCallsCount > 0 && (
        <div className="p-4 rounded-xl bg-amber-50/40 border border-amber-600/40 text-amber-700 text-xs flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
            <span>
              <strong>Warning:</strong> {staleCallsCount} call(s) have been in &apos;in_progress&apos; or &apos;ringing&apos; status for over 2 hours without a webhook completion. Possible orphaned provider session.
            </span>
          </div>
          <button
            onClick={() => setActiveTab('calls')}
            className="text-[11px] text-amber-600 underline hover:text-black cursor-pointer ml-3 shrink-0"
          >
            View Calls
          </button>
        </div>
      )}

      {/* Tabs Header */}
      <div className="border-b border-zinc-200 flex items-center gap-6 text-xs font-medium overflow-x-auto">
        {[
          { key: 'overview', label: 'Overview' },
          { key: 'agents', label: `Agents (${customer.stats?.agentsCount ?? 0})` },
          { key: 'campaigns', label: 'Campaigns' },
          { key: 'calls', label: `Calls (${customer.stats?.callsCount ?? 0})` },
          { key: 'payments', label: 'Payments & Invoices' },
          { key: 'ledger', label: 'Minutes Ledger' },
          { key: 'notes', label: 'Notes & Follow-ups' },
        ].map((tab) => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key as any)}
            className={`pb-3 border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === tab.key
                ? 'border-black text-black font-semibold'
                : 'border-transparent text-zinc-600 hover:text-black'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab 1: Overview */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {/* Account Metadata */}
            <div className="bg-zinc-50 border border-zinc-200 rounded-2xl p-5 space-y-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-600 font-mono">
                Account Metadata
              </h3>
              <div className="space-y-2.5 text-xs">
                <div className="flex justify-between py-1 border-b border-zinc-200/60">
                  <span className="text-zinc-600">Plan features</span>
                  <span className="font-mono text-black">{tierLabel(customer.accountType)}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-zinc-200/60">
                  <span className="text-zinc-600">Company GSTIN</span>
                  <span className="font-mono text-black">{customer.companyGstin || 'Not provided'}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-zinc-200/60">
                  <span className="text-zinc-600">Vobiz Sub-Account</span>
                  <span className="font-mono text-black">
                    {customer.vobizSubAccount?.authId || 'None (shared master)'}
                  </span>
                </div>
                <div className="flex justify-between py-1 border-b border-zinc-200/60">
                  <span className="text-zinc-600">Registered At</span>
                  <span className="font-mono text-black">
                    {fmtDateTime(customer.createdAt)}
                  </span>
                </div>
                <div className="flex justify-between py-1">
                  <span className="text-zinc-600">Last Seen</span>
                  <span className="font-mono text-black">
                    {customer.lastSeenAt ? fmtDateTime(customer.lastSeenAt) : 'Never'}
                  </span>
                </div>
              </div>
            </div>

            {/* KYC Compliance Status */}
            <div className="bg-zinc-50 border border-zinc-200 rounded-2xl p-5 space-y-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-600 font-mono flex items-center justify-between">
                <span>KYC & Verification</span>
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
              </h3>
              {/* customer.kyc = the same summary the customer's own KYC page shows (server kycSummary). */}
              {/* kycNeeded false: no Claritiy-managed number in service (and the managed switch is off), so
                  Claritiy KYC changes nothing for this customer. Own-carrier customers did KYC with that carrier. */}
              {customer.kycNeeded === false && (
                <div className="p-3 bg-white border border-zinc-200 rounded-xl text-xs text-zinc-700" data-testid="kyc-not-needed">
                  <span className="font-semibold text-black">Claritiy KYC: not needed.</span>{' '}
                  {(customer.carrierConnections || []).some((c: any) => c.status === 'active')
                    ? 'They use their own carrier account, which did their KYC. Their calls are not blocked by Claritiy.'
                    : customer.kyc?.source === 'company'
                    ? 'Main carrier account (owner): KYC done with the carrier.'
                    : 'They have no Claritiy-managed number, so there is nothing to verify here.'}
                </div>
              )}
              {customer.kyc && customer.kycNeeded !== false && (
                <div className="flex items-start justify-between gap-2 text-xs">
                  <span className="min-w-0">
                    Carrier KYC:{' '}
                    <span className={customer.kyc.status === 'verified' ? 'text-emerald-600 font-semibold' : customer.kyc.status === 'failed' ? 'text-red-700 font-semibold' : 'text-amber-700 font-semibold'}>
                      {customer.kyc.status.replace('_', ' ')}
                    </span>
                    {customer.kyc.callsBlocked && <span className="text-red-700"> · calls blocked</span>}
                    {customer.kyc.source === 'company' && <span className="block text-[10px] text-zinc-600">Main carrier account (owner) — KYC done with the carrier</span>}
                    {customer.kyc.source === 'own' && <span className="block text-[10px] text-zinc-500">Last checked with the carrier: {customer.kyc.checkedAt ? new Date(customer.kyc.checkedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'not yet'}</span>}
                  </span>
                  {hasPermission('kyc:recheck') && customer.vobizSubAccount && !customer.kyc.simulated && customer.kyc.source === 'own' && (
                    <button onClick={handleKycRecheck} disabled={kycChecking} className="text-[11px] text-zinc-700 hover:text-black underline cursor-pointer disabled:opacity-50">
                      {kycChecking ? 'Checking…' : 'Re-check now'}
                    </button>
                  )}
                </div>
              )}
              <div className="space-y-2.5 text-xs">
                {(!customer.kycDocuments || customer.kycDocuments.length === 0) ? (
                  customer.kycNeeded === false ? null : (
                    <div className="p-3 bg-zinc-100 border border-zinc-200 rounded-xl text-zinc-600 text-xs">
                      No KYC documents uploaded yet.
                    </div>
                  )
                ) : (
                  customer.kycDocuments.map((doc: any) => (
                    <div key={doc.id} className="p-2.5 bg-white border border-zinc-200 rounded-xl flex items-center justify-between">
                      <div>
                        <div className="font-mono text-black font-semibold uppercase text-[11px]">
                          {doc.documentType}
                        </div>
                        <div className="text-[10px] text-zinc-500 font-mono mt-0.5">
                          {doc.panNumber || doc.gstin || doc.aadhaarNumber || 'Document'}
                        </div>
                      </div>
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded-full font-mono uppercase font-semibold ${
                          doc.status === 'verified'
                            ? 'bg-emerald-50/60 text-emerald-600 border border-emerald-200/60'
                            : doc.status === 'failed'
                            ? 'bg-red-50/60 text-red-600 border border-red-200/60'
                            : 'bg-amber-50/60 text-amber-600 border border-amber-200/60'
                        }`}
                      >
                        {doc.status}
                      </span>
                    </div>
                  ))
                )}
                {(customer.carrierConnections || []).map((c: any) => (
                  <div key={c.id} className="p-2.5 bg-white border border-zinc-200 rounded-xl" data-testid="customer-own-carrier">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-black">Own carrier account · {c.provider === 'vobiz' ? 'Vobiz' : c.provider === 'plivo' ? 'Plivo' : c.provider}</span>
                      <span className={`text-[10px] px-2 py-0.5 rounded-full font-mono uppercase font-semibold border ${c.status === 'active' ? 'bg-emerald-50/60 text-emerald-600 border-emerald-200/60' : c.status === 'revoked' ? 'bg-zinc-100 text-zinc-600 border-zinc-200' : 'bg-red-50/60 text-red-600 border-red-200/60'}`}>
                        {c.status === 'active' ? 'connected' : c.status === 'revoked' ? 'disconnected' : c.status.replace('_', ' ')}
                      </span>
                    </div>
                    <div className="text-[10px] text-zinc-500 mt-1">
                      KYC done with that carrier. Last health check: {c.lastHealthAt ? new Date(c.lastHealthAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'not yet'}
                      {c.lastBalance !== null && c.lastBalance !== undefined && ` · balance ${Number(c.lastBalance).toFixed(2)} ${c.balanceCurrency || ''}`}
                    </div>
                    {c.lastHealthError && <div className="text-[10px] text-red-700 mt-0.5 break-words">{c.lastHealthError}</div>}
                  </div>
                ))}
                <div className="pt-2 text-[11px] text-zinc-500">
                  A Claritiy-managed number needs verified KYC before live calls in India. On their own carrier account the customer's carrier did KYC.
                </div>
              </div>
            </div>

            {/* CRM & Governance */}
            <div className="bg-zinc-50 border border-zinc-200 rounded-2xl p-5 space-y-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-600 font-mono flex items-center justify-between">
                <span>CRM & Governance</span>
                {hasPermission('customers:edit') && (
                  <button onClick={openProfile} className="text-[11px] normal-case font-sans text-zinc-700 hover:text-black underline cursor-pointer">
                    Edit risk & tags
                  </button>
                )}
              </h3>
              {(customer.adminProfile?.tags || []).length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {customer.adminProfile.tags.map((t: string) => (
                    <span key={t} className="text-[10px] px-2 py-0.5 rounded-full bg-zinc-100 border border-zinc-200 text-zinc-700 font-mono">{t}</span>
                  ))}
                </div>
              )}
              {customer.adminProfile?.riskNote && (
                <p className="text-[11px] text-amber-700/90 break-words">{customer.adminProfile.riskNote}</p>
              )}
              <div className="space-y-2.5 text-xs">
                <div className="flex justify-between py-1 border-b border-zinc-200/60">
                  <span className="text-zinc-600">Assigned Staff</span>
                  <span className="font-mono text-black">
                    {customer.adminProfile?.assignedStaffId || 'Unassigned'}
                  </span>
                </div>
                <div className="flex justify-between py-1 border-b border-zinc-200/60">
                  <span className="text-zinc-600">Risk Profile</span>
                  <span className="font-mono text-black uppercase font-semibold">
                    {customer.adminProfile?.riskLevel || 'None'}
                  </span>
                </div>
                <div className="flex justify-between py-1 border-b border-zinc-200/60">
                  <span className="text-zinc-600">Configured Numbers</span>
                  <span className="font-mono text-black">
                    {customer.phoneNumbers?.length || 0} numbers
                  </span>
                </div>
                <div className="flex justify-between py-1">
                  <span className="text-zinc-600">Configured Agents</span>
                  <span className="font-mono text-black">{customer.stats?.agentsCount || 0} agents</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab: Agents */}
      {activeTab === 'agents' && (
        <div className="bg-zinc-50 border border-zinc-200 rounded-2xl overflow-hidden shadow-sm">
          <div className="p-4 bg-white border-b border-zinc-200 flex items-center justify-between">
            <div>
              <h3 className="text-xs font-bold text-black uppercase font-mono">Customer Voice Agents</h3>
              <p className="text-[11px] text-zinc-600">Autonomous voice assistants created by this user.</p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-zinc-700">
              <thead className="bg-white text-[11px] uppercase tracking-wider text-zinc-600 font-mono border-b border-zinc-200">
                <tr>
                  <th className="px-5 py-3.5 font-semibold">Agent Name</th>
                  <th className="px-4 py-3.5 font-semibold">Status</th>
                  <th className="px-4 py-3.5 font-semibold">Model / Engine</th>
                  <th className="px-4 py-3.5 font-semibold">Voice</th>
                  <th className="px-4 py-3.5 font-semibold">Direction</th>
                  <th className="px-4 py-3.5 font-semibold">Calls Made</th>
                  <th className="px-4 py-3.5 font-semibold">Campaigns</th>
                  <th className="px-4 py-3.5 font-semibold">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200/60">
                {tabLoading ? (
                  <tr>
                    <td colSpan={8} className="text-center py-10 text-zinc-500">
                      <div className="h-5 w-5 border-2 border-black/20 border-t-black rounded-full animate-spin mx-auto mb-2" />
                      Loading agents...
                    </td>
                  </tr>
                ) : agents.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="text-center py-10 text-zinc-500">
                      No agents configured by this customer.
                    </td>
                  </tr>
                ) : (
                  agents.map((a) => (
                    <tr key={a.id} className="hover:bg-zinc-100/40">
                      <td className="px-5 py-3.5">
                        <div className="font-semibold text-black flex items-center gap-2">
                          <Bot className="h-3.5 w-3.5 text-zinc-600" />
                          <span>{a.name}</span>
                        </div>
                        {a.description && (
                          <div className="text-[11px] text-zinc-600 truncate max-w-xs mt-0.5">{a.description}</div>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-full font-mono uppercase font-semibold border ${
                            a.status === 'active'
                              ? 'bg-emerald-50/60 text-emerald-600 border-emerald-200/60'
                              : 'bg-zinc-100 text-zinc-600 border-zinc-200'
                          }`}
                        >
                          {a.status}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-zinc-700">{a.model || 'gemini-3.8-live'}</td>
                      <td className="px-4 py-3.5 text-zinc-700">{a.voiceName || 'Default'}</td>
                      <td className="px-4 py-3.5 capitalize font-mono text-zinc-600">{a.direction || 'outbound'}</td>
                      <td className="px-4 py-3.5 font-mono text-black font-semibold">{a.callsCount || 0}</td>
                      <td className="px-4 py-3.5 font-mono text-zinc-700">{a.campaignsCount || 0}</td>
                      <td className="px-4 py-3.5 font-mono text-[11px] text-zinc-600">
                        {new Date(a.createdAt).toLocaleDateString()}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab: Campaigns */}
      {activeTab === 'campaigns' && (
        <div className="bg-zinc-50 border border-zinc-200 rounded-2xl overflow-hidden shadow-sm">
          <div className="p-4 bg-white border-b border-zinc-200 flex items-center justify-between">
            <div>
              <h3 className="text-xs font-bold text-black uppercase font-mono">Batch Campaigns</h3>
              <p className="text-[11px] text-zinc-600">Bulk voice broadcast and calling batches.</p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-zinc-700">
              <thead className="bg-white text-[11px] uppercase tracking-wider text-zinc-600 font-mono border-b border-zinc-200">
                <tr>
                  <th className="px-5 py-3.5 font-semibold">Campaign Name</th>
                  <th className="px-4 py-3.5 font-semibold">Agent</th>
                  <th className="px-4 py-3.5 font-semibold">Status</th>
                  <th className="px-4 py-3.5 font-semibold">Recipients</th>
                  <th className="px-4 py-3.5 font-semibold">Completed</th>
                  <th className="px-4 py-3.5 font-semibold">Failed</th>
                  <th className="px-4 py-3.5 font-semibold">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200/60">
                {tabLoading ? (
                  <tr>
                    <td colSpan={7} className="text-center py-10 text-zinc-500">
                      <div className="h-5 w-5 border-2 border-black/20 border-t-black rounded-full animate-spin mx-auto mb-2" />
                      Loading campaigns...
                    </td>
                  </tr>
                ) : campaigns.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="text-center py-10 text-zinc-500">
                      No campaigns found for this customer.
                    </td>
                  </tr>
                ) : (
                  campaigns.map((b) => (
                    <tr key={b.id} className="hover:bg-zinc-100/40">
                      <td className="px-5 py-3.5">
                        <div className="font-semibold text-black flex items-center gap-2">
                          <Megaphone className="h-3.5 w-3.5 text-zinc-600" />
                          <span>{b.name}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-zinc-700">{b.agent?.name || 'Default'}</td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-full font-mono uppercase font-semibold border ${
                            b.status === 'completed'
                              ? 'bg-emerald-50/60 text-emerald-600 border-emerald-200/60'
                              : b.status === 'failed'
                              ? 'bg-red-50/60 text-red-600 border-red-200/60'
                              : 'bg-indigo-50/60 text-indigo-700 border-indigo-200/60'
                          }`}
                        >
                          {b.status}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-black font-semibold">{b.totalRecipients || 0}</td>
                      <td className="px-4 py-3.5 font-mono text-emerald-600">{b.completedCount || 0}</td>
                      <td className="px-4 py-3.5 font-mono text-red-600">{b.failedCount || 0}</td>
                      <td className="px-4 py-3.5 font-mono text-[11px] text-zinc-600">
                        {new Date(b.createdAt).toLocaleDateString()}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab: Calls */}
      {activeTab === 'calls' && (
        <div className="bg-zinc-50 border border-zinc-200 rounded-2xl overflow-hidden shadow-sm">
          <div className="p-4 bg-white border-b border-zinc-200">
            <h3 className="text-xs font-bold text-black uppercase font-mono">Call History</h3>
            <p className="text-[11px] text-zinc-600">All telephone call sessions associated with this customer.</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-zinc-700">
              <thead className="bg-white text-[11px] uppercase tracking-wider text-zinc-600 font-mono border-b border-zinc-200">
                <tr>
                  <th className="px-5 py-3.5 font-semibold">Recipient</th>
                  <th className="px-4 py-3.5 font-semibold">Direction</th>
                  <th className="px-4 py-3.5 font-semibold">Status</th>
                  <th className="px-4 py-3.5 font-semibold">Duration</th>
                  <th className="px-4 py-3.5 font-semibold">Agent</th>
                  <th className="px-4 py-3.5 font-semibold">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200/60">
                {calls.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center py-10 text-zinc-500">
                      No calls recorded for this customer.
                    </td>
                  </tr>
                ) : (
                  calls.map((c) => {
                    const isStale = (c.status === 'in_progress' || c.status === 'ringing') &&
                      Date.now() - new Date(c.createdAt).getTime() > 2 * 60 * 60 * 1000;

                    return (
                      <tr key={c.id} className="hover:bg-zinc-100/40">
                        <td className="px-5 py-3.5 font-mono text-black">{c.recipientPhoneNumber}</td>
                        <td className="px-4 py-3.5 capitalize text-zinc-600">{c.callDirection || 'outbound'}</td>
                        <td className="px-4 py-3.5">
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full font-mono uppercase font-semibold border ${
                              c.status === 'completed'
                                ? 'bg-emerald-50/60 text-emerald-600 border-emerald-200/60'
                                : c.status === 'failed'
                                ? 'bg-red-50/60 text-red-600 border-red-200/60'
                                : isStale
                                ? 'bg-amber-50/60 text-amber-700 border-amber-600 font-bold animate-pulse'
                                : 'bg-zinc-100 text-zinc-700 border-zinc-300'
                            }`}
                          >
                            {c.status} {isStale ? '(STALE)' : ''}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 font-mono text-zinc-800">
                          {Math.floor((c.durationSeconds || 0) / 60)}m {(c.durationSeconds || 0) % 60}s
                        </td>
                        <td className="px-4 py-3.5 text-zinc-700">{c.agent?.name || 'Default'}</td>
                        <td className="px-4 py-3.5 text-[11px] font-mono text-zinc-600">
                          {new Date(c.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab: Payments & Invoices */}
      {activeTab === 'payments' && (
        <div className="bg-zinc-50 border border-zinc-200 rounded-2xl overflow-hidden shadow-sm">
          <div className="p-4 bg-white border-b border-zinc-200">
            <h3 className="text-xs font-bold text-black uppercase font-mono">Payment Transactions & Invoices</h3>
            <p className="text-[11px] text-zinc-600">Billing history, plan upgrades, and GST invoices.</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-zinc-700">
              <thead className="bg-white text-[11px] uppercase tracking-wider text-zinc-600 font-mono border-b border-zinc-200">
                <tr>
                  <th className="px-5 py-3.5 font-semibold">Payment / Order ID</th>
                  <th className="px-4 py-3.5 font-semibold">Plan</th>
                  <th className="px-4 py-3.5 font-semibold">Amount</th>
                  <th className="px-4 py-3.5 font-semibold">Status</th>
                  <th className="px-4 py-3.5 font-semibold">Invoice No.</th>
                  <th className="px-4 py-3.5 font-semibold">GST Breakdown</th>
                  <th className="px-4 py-3.5 font-semibold">Date</th>
                  <th className="px-4 py-3.5 font-semibold text-right">PDF</th>
                  {hasPermission('refunds:manage') && <th className="px-4 py-3.5 font-semibold text-right">Refund</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200/60">
                {tabLoading ? (
                  <tr>
                    <td colSpan={8} className="text-center py-10 text-zinc-500">
                      <div className="h-5 w-5 border-2 border-black/20 border-t-black rounded-full animate-spin mx-auto mb-2" />
                      Loading payments...
                    </td>
                  </tr>
                ) : payments.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="text-center py-10 text-zinc-500">
                      No payment transactions recorded for this customer.
                    </td>
                  </tr>
                ) : (
                  payments.map((p) => {
                    const inv = p.invoice;
                    return (
                      <tr key={p.id} className="hover:bg-zinc-100/40">
                        <td className="px-5 py-3.5">
                          <div className="font-mono text-black text-[11px]">{p.paymentId || p.orderId}</div>
                          {p.source && (
                            <div className="text-[10px] text-zinc-500 uppercase font-mono mt-0.5">
                              Src: {p.source}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3.5 font-mono text-zinc-800">{p.planName}</td>
                        <td className="px-4 py-3.5 font-mono font-semibold text-black">
                          {inr(p.amount)}
                        </td>
                        <td className="px-4 py-3.5">
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full font-mono uppercase font-semibold border ${
                              p.status === 'paid' || p.status === 'completed'
                                ? 'bg-emerald-50/60 text-emerald-600 border-emerald-200/60'
                                : 'bg-zinc-100 text-zinc-600 border-zinc-200'
                            }`}
                          >
                            {p.status}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 font-mono text-zinc-700">
                          {inv?.invoiceNumber || p.invoiceNo || '—'}
                        </td>
                        <td className="px-4 py-3.5 font-mono text-[11px] text-zinc-600">
                          {inv ? (
                            <div>
                              <span>₹{inv.subtotalInr} + ₹{inv.gstAmountInr} (GST)</span>
                            </div>
                          ) : (
                            <span>18% inclusive</span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 font-mono text-[11px] text-zinc-600">
                          {fmtDate(p.createdAt)}
                        </td>
                        <td className="px-4 py-3.5 text-right">
                          {inv?.pdfUrl ? (
                            <a
                              href={inv.pdfUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] text-zinc-700 hover:text-black underline cursor-pointer"
                            >
                              <FileText className="h-3.5 w-3.5" />
                              <span>View PDF</span>
                            </a>
                          ) : (
                            <span className="text-[10px] text-zinc-400 font-mono">Not yet generated</span>
                          )}
                        </td>
                        {hasPermission('refunds:manage') && (
                          <td className="px-4 py-3.5 text-right">
                            {(p.status === 'completed' || p.status === 'paid') && p.paymentId && Number(p.amount) > 0 ? (
                              <button
                                onClick={() => setRefundTarget({ id: p.id, amount: Number(p.amount), planName: p.planName, paymentId: p.paymentId })}
                                className="text-[11px] text-red-700 hover:text-black underline cursor-pointer"
                              >
                                Refund
                              </button>
                            ) : (
                              <span className="text-[10px] text-zinc-400 font-mono">—</span>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab: Minutes Ledger */}
      {activeTab === 'ledger' && (
        <div className="bg-zinc-50 border border-zinc-200 rounded-2xl overflow-hidden shadow-sm">
          <div className="p-4 bg-white border-b border-zinc-200 flex items-center justify-between">
            <div>
              <h3 className="text-xs font-bold text-black uppercase font-mono">Minutes Transaction Ledger</h3>
              <p className="text-[11px] text-zinc-600">
                Immutable, append-only financial audit trail for this customer.
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-zinc-700">
              <thead className="bg-white text-[11px] uppercase tracking-wider text-zinc-600 font-mono border-b border-zinc-200">
                <tr>
                  <th className="px-5 py-3 font-semibold">Date & Time</th>
                  <th className="px-4 py-3 font-semibold">Delta</th>
                  <th className="px-4 py-3 font-semibold">Reason</th>
                  <th className="px-4 py-3 font-semibold">Actor</th>
                  <th className="px-4 py-3 font-semibold">Balance After</th>
                  <th className="px-4 py-3 font-semibold">Idempotency Key</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200/60">
                {ledgerEntries.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center py-10 text-zinc-500">
                      No ledger transactions recorded yet.
                    </td>
                  </tr>
                ) : (
                  ledgerEntries.map((e) => {
                    const isCredit = e.deltaSeconds > 0;
                    const deltaMins = (Math.abs(e.deltaSeconds) / 60).toFixed(1);
                    return (
                      <tr key={e.id} className="hover:bg-zinc-100/40 font-mono">
                        <td className="px-5 py-3 text-zinc-600 text-[11px]">
                          {fmtDateTime(e.createdAt)}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`px-2 py-0.5 rounded font-bold ${
                              isCredit ? 'text-emerald-600 bg-emerald-50/60' : 'text-red-600 bg-red-50/60'
                            }`}
                          >
                            {isCredit ? `+${deltaMins}` : `-${deltaMins}`} min
                          </span>
                        </td>
                        <td className="px-4 py-3 font-sans text-black capitalize">{String(e.reason).split('_').join(' ')}</td>
                        <td className="px-4 py-3 text-zinc-600 text-[11px] uppercase">
                          {e.actorType} {e.actorId ? `(${e.actorId.slice(0, 8)})` : ''}
                        </td>
                        <td className="px-4 py-3 font-bold text-black">
                          {(e.balanceAfterSeconds / 60).toFixed(1)} min
                        </td>
                        <td className="px-4 py-3 text-[10px] text-zinc-500 truncate max-w-xs">
                          {e.idempotencyKey}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab: CRM Notes & Follow-ups */}
      {activeTab === 'notes' && (
        <div className="space-y-6">
          {/* Add Note Form */}
          <form onSubmit={handleAddNote} className="bg-zinc-50 border border-zinc-200 rounded-2xl p-4">
            <h3 className="text-xs font-semibold text-black uppercase font-mono mb-2">Add Staff Note</h3>
            <textarea
              value={modalInput.noteText}
              onChange={(e) => setModalInput({ ...modalInput, noteText: e.target.value })}
              placeholder="Record notes from phone call, sales discussion, KYC inquiry, or risk review..."
              rows={3}
              required
              className="w-full p-3 rounded-xl bg-white border border-zinc-200 text-xs text-black placeholder-zinc-500 focus:outline-none focus:border-zinc-500"
            />
            <div className="mt-3 flex justify-end">
              <button
                type="submit"
                disabled={modalLoading || !modalInput.noteText.trim()}
                className="px-4 py-2 bg-black hover:bg-zinc-800 text-white font-semibold rounded-xl text-xs cursor-pointer disabled:opacity-50"
              >
                Save Note
              </button>
            </div>
          </form>

          {/* Notes list */}
          <div className="space-y-3">
            {notes.map((n) => (
              <div key={n.id} className="p-4 rounded-xl bg-zinc-50 border border-zinc-200 flex items-start gap-3">
                <MessageSquare className="h-4 w-4 text-zinc-600 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between text-[11px] text-zinc-600 mb-1">
                    <span className="font-semibold text-black">{n.staffEmail || 'Staff Member'}</span>
                    <span className="font-mono">{fmtDateTime(n.createdAt)}</span>
                  </div>
                  <p className="text-xs text-zinc-800 whitespace-pre-wrap">{n.body}</p>
                </div>
              </div>
            ))}
          </div>

          {/* Scheduled Follow-ups */}
          {hasPermission('customers:edit') && (
            <form onSubmit={handleAddFollowUp} className="bg-zinc-50 border border-zinc-200 rounded-2xl p-4 grid grid-cols-1 md:grid-cols-[1fr_auto_auto] gap-3 items-end">
              <div className="min-w-0">
                <label className={labelClass}>Follow-up</label>
                <input value={followUpInput.note} onChange={(e) => setFollowUpInput({ ...followUpInput, note: e.target.value })} maxLength={2000} placeholder="e.g. Call back about Enterprise pricing" className={fieldClass} required />
              </div>
              <div>
                <label className={labelClass}>Due (IST)</label>
                <input type="date" value={followUpInput.dueAt} onChange={(e) => setFollowUpInput({ ...followUpInput, dueAt: e.target.value })} className={fieldClass} required />
              </div>
              <button type="submit" disabled={modalLoading || !followUpInput.note.trim() || !followUpInput.dueAt} className={primaryBtn}>Schedule</button>
            </form>
          )}
          {followUps.length > 0 && (
            <div className="pt-4 border-t border-zinc-200 space-y-3">
              <h4 className="text-xs font-semibold text-black uppercase font-mono">Scheduled Follow-Ups</h4>
              <div className="space-y-2">
                {followUps.map((f) => (
                  <div key={f.id} className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-200 flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2.5">
                      <Clock className="h-4 w-4 text-amber-600 shrink-0" />
                      <div>
                        <p className="font-medium text-black">{f.note}</p>
                        <p className="text-[11px] text-zinc-600 font-mono mt-0.5">
                          Due: {fmtDate(f.dueAt)}
                        </p>
                      </div>
                    </div>
                    {f.doneAt ? (
                      <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-50/60 text-emerald-600 border border-emerald-200/60 font-mono shrink-0">
                        COMPLETED
                      </span>
                    ) : (
                      <div className="flex items-center gap-2 shrink-0">
                        <span className={`text-[10px] px-2 py-0.5 rounded font-mono border ${new Date(f.dueAt).getTime() < Date.now() ? 'bg-red-50/60 text-red-700 border-red-200/60' : 'bg-amber-50/60 text-amber-600 border-amber-200/60'}`}>
                          {new Date(f.dueAt).getTime() < Date.now() ? 'OVERDUE' : 'PENDING'}
                        </span>
                        {hasPermission('customers:edit') && (
                          <button onClick={() => handleFollowUpDone(f.id)} className="text-[11px] text-zinc-700 hover:text-black underline cursor-pointer">Mark done</button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Action Modals */}
      {actionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="bg-zinc-50 border border-zinc-200 rounded-2xl p-6 max-w-md w-full shadow-2xl">
            <h3 className="text-base font-bold text-black mb-1 capitalize">
              {actionModal === 'grant' && 'Grant Promotional Minutes'}
              {actionModal === 'deduct' && 'Deduct Minutes'}
              {actionModal === 'suspend' && 'Suspend Customer Account'}
              {actionModal === 'restrict' && 'Restrict Customer Account'}
              {actionModal === 'restore' && 'Restore Customer Account'}
              {actionModal === 'forceLogout' && 'Sign the customer out everywhere'}
              {actionModal === 'revokeKeys' && 'Revoke all API keys'}
            </h3>
            {actionModal === 'forceLogout' && (
              <p className="text-xs text-amber-700/90 mb-2">Every browser and device this customer is signed in on is signed out at its next request. They can sign in again with their password or Google.</p>
            )}
            {actionModal === 'revokeKeys' && (
              <p className="text-xs text-amber-700/90 mb-2">All active API keys stop working immediately. Automations that use them will fail until the customer creates new keys.</p>
            )}
            <p className="text-xs text-zinc-600 mb-4">
              All mutating administrative actions are immutably logged with actor identity.
            </p>

            {modalError && (
              <div className="mb-4 p-3 rounded-xl bg-red-50/40 border border-red-500/20 text-red-700 text-xs flex items-center gap-2">
                <AlertCircle className="h-4 w-4 text-red-600 shrink-0" />
                <span>{modalError}</span>
              </div>
            )}

            <form onSubmit={handleActionSubmit} className="space-y-4">
              {(actionModal === 'grant' || actionModal === 'deduct') && (
                <div>
                  <label className="block text-xs font-mono uppercase text-zinc-600 mb-1">Minutes Quantity</label>
                  <input
                    type="number"
                    min={1}
                    max={100000}
                    step={1}
                    value={modalInput.minutes}
                    onChange={(e) => setModalInput({ ...modalInput, minutes: parseInt(e.target.value, 10) || 0 })}
                    required
                    className="w-full px-3 py-2 bg-white border border-zinc-200 rounded-xl text-xs text-black"
                  />
                  <p className="text-[10px] text-zinc-500 mt-1">Whole minutes, 1 to 1,00,000. Your role's caps apply.</p>
                </div>
              )}

              {actionModal === 'suspend' && (
                <div>
                  <label className="block text-xs font-mono uppercase text-zinc-600 mb-1">Suspension Category</label>
                  <select
                    value={modalInput.category}
                    onChange={(e) => setModalInput({ ...modalInput, category: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-zinc-200 rounded-xl text-xs text-black"
                  >
                    {SUSPENSION_CATEGORIES.map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </div>
              )}

              {actionModal === 'deduct' && staff?.role === 'owner' && (
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="allowNegative"
                    checked={modalInput.allowNegative}
                    onChange={(e) => setModalInput({ ...modalInput, allowNegative: e.target.checked })}
                    className="rounded bg-white border-zinc-200"
                  />
                  <label htmlFor="allowNegative" className="text-xs text-zinc-700">
                    Allow balance to go negative (Owner override)
                  </label>
                </div>
              )}

              <div>
                <label className="block text-xs font-mono uppercase text-zinc-600 mb-1">Mandatory Audit Reason</label>
                <textarea
                  value={modalInput.reason}
                  onChange={(e) => setModalInput({ ...modalInput, reason: e.target.value })}
                  placeholder="Detailed justification for this administrative operation..."
                  required
                  rows={3}
                  className="w-full p-3 bg-white border border-zinc-200 rounded-xl text-xs text-black placeholder-zinc-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setActionModal(null)}
                  className="px-3.5 py-2 bg-zinc-100 hover:bg-zinc-200 text-zinc-700 rounded-xl text-xs cursor-pointer border border-zinc-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={modalLoading || modalInput.reason.trim().length < 3}
                  className="px-4 py-2 bg-black hover:bg-zinc-800 text-white font-semibold rounded-xl text-xs cursor-pointer disabled:opacity-50"
                >
                  {modalLoading ? 'Executing...' : 'Confirm Operation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <RefundDialog
        target={refundTarget}
        onClose={() => setRefundTarget(null)}
        onDone={(msg) => { setRefundTarget(null); setNotice(msg); fetchCustomer(); loadTabData(); }}
      />

      <AccountDetailsDialog
        open={accountOpen}
        customer={customer}
        onClose={() => setAccountOpen(false)}
        onSaved={(msg) => { setAccountOpen(false); setNotice(msg); fetchCustomer(); }}
      />

      <Dialog open={profileOpen} onClose={() => { if (!modalLoading) setProfileOpen(false); }} title="Risk level and tags" description="Internal only: customers never see these.">
        <ErrorNote message={profileError} />
        <form onSubmit={saveProfile} className="space-y-4">
          <div>
            <label className={labelClass}>Risk level</label>
            <select value={profileInput.riskLevel} onChange={(e) => setProfileInput({ ...profileInput, riskLevel: e.target.value })} className={fieldClass}>
              <option value="none">None</option>
              <option value="watch">Watch</option>
              <option value="high">High</option>
            </select>
          </div>
          <div>
            <label className={labelClass}>Risk note</label>
            <textarea value={profileInput.riskNote} onChange={(e) => setProfileInput({ ...profileInput, riskNote: e.target.value })} maxLength={1000} rows={2} className={fieldClass} />
          </div>
          <div>
            <label className={labelClass}>Tags (comma separated)</label>
            <input value={profileInput.tags} onChange={(e) => setProfileInput({ ...profileInput, tags: e.target.value })} placeholder="vip, reseller" className={fieldClass} />
          </div>
          <ReasonField value={profileInput.reason} onChange={(v) => setProfileInput({ ...profileInput, reason: v })} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setProfileOpen(false)} className={secondaryBtn} disabled={modalLoading}>Cancel</button>
            <button type="submit" className={primaryBtn} disabled={modalLoading || !reasonOk(profileInput.reason)}>{modalLoading ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </Dialog>
    </div>
  );
};
