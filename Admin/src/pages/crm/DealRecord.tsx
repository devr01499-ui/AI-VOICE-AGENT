/**
 * Full-page deal record (Zoho-style): header with quick actions, a clickable stage path, and three
 * columns: details | activity composer + timeline | tasks, invoice and key facts.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { adminFetch, newRequestKey } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { fmtDate, fmtDateTime, inr, tierLabel } from '../../lib/format';
import { ErrorNote, dangerBtn, fieldClass, primaryBtn, secondaryBtn } from '../../components/Dialog';
import { DuplicateWarning, LostDialog } from '../../components/crm/dialogs';
import { Avatar, FlagChips, Panel, RatingDot } from '../../components/crm/ui';
import {
  CALL_OUTCOMES, DealDetail, Duplicate, INDUSTRIES, KIND_LABEL, LEAD_SOURCES, LEAD_SOURCE_LABEL, LOG_LABEL, RATINGS, RATING_LABEL,
  SOURCE_LABEL, STAGE_COLOR, STAGE_LABEL, STAGE_PROBABILITY, Stage, istDateInput, quickTimes, relTime, stageLabel,
} from '../../lib/crm';
import type { CrmViewProps } from '../CrmPage';
import { ArrowLeft, CalendarPlus, Check, ExternalLink, Mail, Phone, Trash2 } from 'lucide-react';

interface PlanOption { key: string; name: string; priceInr: number; customerUserId?: string | null }
const BUILT_IN_FALLBACK: PlanOption[] = [
  { key: 'starter', name: 'Starter', priceInr: 800 },
  { key: 'startup', name: 'Startup', priceInr: 3799 },
  { key: 'growth', name: 'Growth', priceInr: 10799 },
  { key: 'enterprise', name: 'Enterprise', priceInr: 30799 },
];
let planCache: { at: number; plans: PlanOption[] } | null = null;
const PATH: Stage[] = ['signup', 'lead', 'demo', 'follow_up', 'invoice', 'won'];
const lbl = 'block text-[10px] font-mono uppercase text-zinc-600 mb-0.5';
const blankForm = { title: '', contactName: '', company: '', email: '', phone: '', valueInr: '', ownerStaffId: '', leadSource: '', rating: '', expectedCloseAt: '', industry: '', nextStep: '' };
type FormState = typeof blankForm;

export const DealRecord: React.FC<CrmViewProps & { dealId: string; onOpenCustomer?: (id: string) => void }> = ({ dealId, staffList, go, openDeal, schedule, notify, version, onOpenCustomer }) => {
  const { hasPermission, staff } = useAuth();
  const canEdit = hasPermission('crm:edit');
  const canDelete = hasPermission('crm:delete');
  const [deal, setDeal] = useState<DealDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<FormState>(blankForm);
  const [dupes, setDupes] = useState<Duplicate[]>([]);
  const [plans, setPlans] = useState<PlanOption[]>(BUILT_IN_FALLBACK);
  const [lostOpen, setLostOpen] = useState(false);
  const [log, setLog] = useState<{ type: 'note' | 'call' | 'email' | 'meeting'; outcome: string; body: string }>({ type: 'note', outcome: '', body: '' });
  const [timelineFilter, setTimelineFilter] = useState<'all' | 'notes' | 'stage'>('all');
  const [invoice, setInvoice] = useState({ planKey: 'growth', discountPercent: '0', note: '', key: newRequestKey() });
  const [linkQuery, setLinkQuery] = useState('');
  const [linkResults, setLinkResults] = useState<Array<{ id: string; email: string; fullName: string | null }>>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const [snoozing, setSnoozing] = useState<string | null>(null);

  const toForm = (d: DealDetail): FormState => ({
    title: d.title, contactName: d.contactName || '', company: d.company || '', email: d.email || '', phone: d.phone || '',
    valueInr: d.valueInr == null ? '' : String(d.valueInr), ownerStaffId: d.ownerStaffId || '', leadSource: d.leadSource || '', rating: d.rating || '',
    expectedCloseAt: istDateInput(d.expectedCloseAt), industry: d.industry || '', nextStep: d.nextStep || '',
  });
  const load = useCallback(async () => {
    try {
      setError(null);
      const res = await adminFetch<{ data: DealDetail }>(`/api/v2/admin/crm/deals/${dealId}`);
      setDeal(res.data);
      setForm(toForm(res.data));
      setDupes([]);
    } catch (err: any) {
      setError(err?.message || 'Could not open the deal');
    }
  }, [dealId]);
  useEffect(() => { setDeal(null); setConfirmDelete(false); setLinkResults([]); load(); }, [load, version]);

  useEffect(() => {
    if (!canEdit || !hasPermission('plans:manage')) return;
    // Opening deal after deal must not re-download the plan list each time (rate limit, speed).
    if (planCache && Date.now() - planCache.at < 5 * 60_000) { setPlans(planCache.plans); return; }
    adminFetch<{ data: any[]; builtIn: any[] }>('/api/v2/admin/plans')
      .then((res) => {
        const builtIn = (res.builtIn || []).filter((p) => p.purchasable !== false && p.priceInr > 1).map((p) => ({ key: p.key, name: p.name, priceInr: p.priceInr }));
        const custom = (res.data || []).filter((p) => p.active).map((p) => ({ key: p.key, name: `${p.name} (custom${p.customerUserId ? ', one customer' : ''})`, priceInr: p.priceInr, customerUserId: p.customerUserId }));
        planCache = { at: Date.now(), plans: [...builtIn, ...custom] };
        setPlans(planCache.plans);
      })
      .catch(() => { /* the built-in list stays */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit]);

  /** Runs one action; true when it worked (forms reset only then, so nothing typed is lost). */
  const run = async (fn: () => Promise<unknown>, done: string): Promise<boolean> => {
    try {
      setBusy(true);
      setError(null);
      await fn();
      notify(done);
      return true;
    } catch (err: any) {
      if (err?.code === 'DUPLICATE' && Array.isArray(err?.data?.duplicates)) setDupes(err.data.duplicates);
      setError(err?.message || 'That did not work');
      if (err?.code === 'STAGE_CHANGED') load();
      return false;
    } finally {
      setBusy(false);
    }
  };
  const api = {
    post: (path: string, body: unknown) => adminFetch(path, { method: 'POST', body: JSON.stringify(body) }),
    patch: (path: string, body: unknown) => adminFetch(path, { method: 'PATCH', body: JSON.stringify(body) }),
  };

  if (!deal) return <div className="flex-1"><ErrorNote message={error} />{!error && <p className="text-xs text-zinc-500 p-6">Loading the deal…</p>}</div>;

  const move = (to: Stage, lostReason?: string) => {
    if (to === deal.stage || !canEdit) return;
    if (to === 'lost' && !lostReason) { setLostOpen(true); return; }
    run(() => api.post(`/api/v2/admin/crm/deals/${deal.id}/move`, { stage: to, fromStage: deal.stage, lostReason }), `Moved to ${STAGE_LABEL[to]}.`);
  };

  const saveDetails = (e: React.FormEvent) => {
    e.preventDefault();
    const before = toForm(deal);
    const body: Record<string, unknown> = {};
    (Object.keys(form) as Array<keyof FormState>).forEach((k) => {
      if (form[k].trim() === before[k]) return;
      body[k] = k === 'valueInr' ? (form.valueInr === '' ? null : Number(form.valueInr)) : form[k].trim() || null;
    });
    if (!Object.keys(body).length) { notify('Nothing changed.'); return; }
    if (dupes.length) body.allowDuplicate = true;
    run(() => api.patch(`/api/v2/admin/crm/deals/${deal.id}`, body), 'Deal saved.');
  };

  const addLog = (e: React.FormEvent) => {
    e.preventDefault();
    const body = { type: log.type, outcome: log.type === 'call' ? log.outcome : undefined, body: log.body.trim() || undefined };
    run(() => api.post(`/api/v2/admin/crm/deals/${deal.id}/notes`, body), `${LOG_LABEL[log.type]} saved.`).then((ok) => ok && setLog({ type: log.type, outcome: '', body: '' }));
  };

  const searchAccounts = async () => {
    if (linkQuery.trim().length < 2) return;
    try {
      const res = await adminFetch<{ data: any[] }>(`/api/v2/admin/customers?q=${encodeURIComponent(linkQuery.trim())}&limit=8`);
      setLinkResults((res.data || []).map((u) => ({ id: u.id, email: u.email, fullName: u.fullName })));
      if (!res.data?.length) setError('No account matches that search.');
    } catch (err: any) {
      setError(err?.message || 'Search failed');
    }
  };

  const open = deal.appointments.filter((a) => !a.doneAt).sort((a, b) => +new Date(a.dueAt) - +new Date(b.dueAt));
  const closed = deal.appointments.filter((a) => a.doneAt);
  const pending = deal.invoiceRequests.find((r) => r.status === 'pending' || r.status === 'processing');
  const selectedPlan = plans.find((p) => p.key === invoice.planKey);
  const discount = Number(invoice.discountPercent) || 0;
  const mayChangeTask = (staffId: string) => staffId === staff?.id || staff?.role === 'owner' || staff?.role === 'admin';
  const days = Math.max(0, Math.floor((Date.now() - new Date(deal.stageChangedAt).getTime()) / 86_400_000));
  const timeline = deal.activities.filter((a) => timelineFilter === 'all' || (timelineFilter === 'notes' ? ['note', 'call', 'email', 'meeting'].includes(a.type) : a.type === 'stage' || (a.type === 'system' && a.toStage)));
  const setF = (k: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });
  const stagePath = deal.stage === 'renewal' ? [...PATH, 'renewal' as Stage] : PATH;
  const curIdx = stagePath.indexOf(deal.stage);

  return (
    <div className="flex flex-col gap-3 flex-1 min-h-0 overflow-y-auto pr-0.5">
      {/* Header */}
      <div className="bg-white border border-zinc-200 rounded-xl p-3 flex flex-col gap-3 shrink-0">
        <div className="flex flex-wrap items-start gap-3">
          <button type="button" onClick={() => go('/crm/pipeline')} aria-label="Back to the pipeline" className="p-1.5 rounded-lg border border-zinc-200 text-zinc-700 hover:border-zinc-400 cursor-pointer"><ArrowLeft className="h-4 w-4" /></button>
          <div className="min-w-0 flex-1">
            <h1 className="text-lg font-bold text-black break-words flex items-center gap-2">{deal.title} <RatingDot rating={deal.rating} withLabel /></h1>
            <p className="text-xs text-zinc-600">
              {[deal.contactName, deal.company !== deal.title ? deal.company : null].filter(Boolean).join(' · ') || 'No contact person yet'} · {deal.leadSource ? LEAD_SOURCE_LABEL[deal.leadSource] : SOURCE_LABEL[deal.source] || deal.source} · added {fmtDate(deal.createdAt)}
            </p>
            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
              {deal.account ? (
                <span className={`px-2 py-0.5 rounded-full border text-[11px] ${['free', 'trial'].includes(deal.account.plan) ? 'border-zinc-300 bg-zinc-100 text-zinc-700' : 'border-green-300 bg-green-50 text-green-800'}`}>Account · {tierLabel(deal.account.plan)}{deal.account.planExpiresAt ? ` · ends ${fmtDate(deal.account.planExpiresAt)}` : ''}</span>
              ) : <span className="px-2 py-0.5 rounded-full border border-zinc-300 bg-zinc-100 text-zinc-600 text-[11px]">Prospect · no account yet</span>}
              {onOpenCustomer && deal.userId && <button type="button" onClick={() => onOpenCustomer(deal.userId!)} className="inline-flex items-center gap-1 text-[11px] underline text-zinc-700 cursor-pointer">Customer 360 <ExternalLink className="h-3 w-3" /></button>}
              <FlagChips flags={deal.flags} max={4} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="text-right mr-2">
              <div className="text-[10px] font-mono uppercase text-zinc-600">Expected value</div>
              <div className="text-base font-bold tabular-nums text-black">{deal.valueInr != null ? inr(deal.valueInr) : '—'}</div>
            </div>
            {deal.phone && <a href={`tel:${deal.phone}`} className={`${secondaryBtn} inline-flex items-center gap-1`}><Phone className="h-3.5 w-3.5" /> Call</a>}
            {deal.email && <a href={`mailto:${deal.email}`} className={`${secondaryBtn} inline-flex items-center gap-1`}><Mail className="h-3.5 w-3.5" /> Email</a>}
            {canEdit && <button type="button" onClick={() => schedule({ dealId: deal.id, title: deal.title, kind: deal.stage === 'renewal' ? 'renewal' : undefined })} className={`${primaryBtn} inline-flex items-center gap-1`}><CalendarPlus className="h-3.5 w-3.5" /> Schedule task</button>}
          </div>
        </div>

        {/* Stage path */}
        <div className="flex flex-wrap items-stretch gap-1" role="group" aria-label="Stage">
          {stagePath.map((s, i) => {
            const isCur = s === deal.stage;
            const passed = curIdx >= 0 && i < curIdx;
            return (
              <button
                key={s}
                type="button"
                disabled={!canEdit || busy || isCur}
                aria-current={isCur ? 'step' : undefined}
                onClick={() => move(s)}
                title={isCur ? `In ${STAGE_LABEL[s]} for ${days} day${days === 1 ? '' : 's'}` : `Move to ${STAGE_LABEL[s]}`}
                className={`flex-1 min-w-[96px] px-3 py-1.5 text-xs rounded-md border transition-colors ${isCur ? 'text-white font-semibold border-transparent' : passed ? 'bg-zinc-100 text-zinc-700 border-zinc-200' : 'bg-white text-zinc-600 border-zinc-200'} ${canEdit && !isCur ? 'hover:border-zinc-500 cursor-pointer' : ''}`}
                style={isCur ? { backgroundColor: STAGE_COLOR[s] } : undefined}
              >
                {passed && <Check className="h-3 w-3 inline mr-1" />}{STAGE_LABEL[s]}{isCur ? ` · ${days}d` : ''}
              </button>
            );
          })}
          <button type="button" disabled={!canEdit || busy || deal.stage === 'lost'} onClick={() => move('lost')} className={`px-3 py-1.5 text-xs rounded-md border ${deal.stage === 'lost' ? 'bg-zinc-600 text-white border-transparent font-semibold' : 'border-zinc-200 text-zinc-600 hover:border-red-400 hover:text-red-700 cursor-pointer'}`}>
            {deal.stage === 'lost' ? `Lost · ${deal.lostReason || ''}` : 'Mark lost'}
          </button>
        </div>
      </div>

      <ErrorNote message={error} />
      <DuplicateWarning items={dupes} onOpen={openDeal} />

      <div className="grid grid-cols-1 lg:grid-cols-[320px_minmax(0,1fr)] xl:grid-cols-[320px_minmax(0,1fr)_340px] 2xl:grid-cols-[360px_minmax(0,1fr)_380px] gap-3 items-start">
        {/* Details */}
        <Panel title="Details">
          <form onSubmit={saveDetails} className="space-y-2.5 text-xs">
            <label className="block"><span className={lbl}>Deal / business name</span><input value={form.title} onChange={setF('title')} maxLength={120} disabled={!canEdit} className={fieldClass} /></label>
            <div className="grid grid-cols-2 gap-2">
              <label><span className={lbl}>Contact person</span><input value={form.contactName} onChange={setF('contactName')} maxLength={120} disabled={!canEdit} className={fieldClass} /></label>
              <label><span className={lbl}>Company</span><input value={form.company} onChange={setF('company')} maxLength={160} disabled={!canEdit} className={fieldClass} /></label>
              <label className="col-span-2"><span className={lbl}>Phone</span><input value={form.phone} onChange={setF('phone')} maxLength={32} inputMode="tel" disabled={!canEdit} className={fieldClass} /></label>
              <label className="col-span-2"><span className={lbl}>Email</span><input type="email" value={form.email} onChange={setF('email')} maxLength={254} disabled={!canEdit} className={fieldClass} /></label>
              <label><span className={lbl}>Expected value (₹)</span><input type="number" min={0} step={1} value={form.valueInr} onChange={setF('valueInr')} disabled={!canEdit} className={fieldClass} /></label>
              <label><span className={lbl}>Closing date</span><input type="date" value={form.expectedCloseAt} onChange={setF('expectedCloseAt')} disabled={!canEdit} className={fieldClass} /></label>
              <label><span className={lbl}>Lead source</span>
                <select value={form.leadSource} onChange={setF('leadSource')} disabled={!canEdit} className={fieldClass}>
                  <option value="">Not set</option>
                  {LEAD_SOURCES.map((s) => <option key={s} value={s}>{LEAD_SOURCE_LABEL[s]}</option>)}
                </select>
              </label>
              <label><span className={lbl}>Rating</span>
                <select value={form.rating} onChange={setF('rating')} disabled={!canEdit} className={fieldClass}>
                  <option value="">Not rated</option>
                  {RATINGS.map((r) => <option key={r} value={r}>{RATING_LABEL[r]}</option>)}
                </select>
              </label>
              <label><span className={lbl}>Industry</span>
                <input list="crm-record-industries" value={form.industry} onChange={setF('industry')} maxLength={80} disabled={!canEdit} className={fieldClass} />
                <datalist id="crm-record-industries">{INDUSTRIES.map((i) => <option key={i} value={i} />)}</datalist>
              </label>
              <label><span className={lbl}>Owner</span>
                <select value={form.ownerStaffId} onChange={setF('ownerStaffId')} disabled={!canEdit} className={fieldClass}>
                  <option value="">Nobody yet</option>
                  {staffList.map((s) => <option key={s.id} value={s.id}>{s.name || s.email}</option>)}
                </select>
              </label>
            </div>
            <label className="block"><span className={lbl}>Next step</span><input value={form.nextStep} onChange={setF('nextStep')} maxLength={200} placeholder="e.g. Send the Hindi demo recording" disabled={!canEdit} className={fieldClass} /></label>
            {canEdit && <div className="flex justify-end"><button type="submit" className={primaryBtn} disabled={busy}>{dupes.length ? 'Save anyway' : 'Save details'}</button></div>}
          </form>
          {canEdit && !deal.userId && (
            <div className="mt-4 pt-3 border-t border-zinc-200 space-y-2 text-xs">
              <div className={lbl}>Link to the customer’s account</div>
              <p className="text-[11px] text-zinc-500">Needed before an invoice: once the prospect signs up, find their account and link it.</p>
              <div className="flex gap-2">
                <input aria-label="Search accounts" value={linkQuery} onChange={(e) => setLinkQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); searchAccounts(); } }} placeholder="Email, name or phone" className={fieldClass} />
                <button type="button" onClick={searchAccounts} className={secondaryBtn}>Search</button>
              </div>
              {linkResults.map((u) => (
                <div key={u.id} className="flex items-center justify-between gap-2 border border-zinc-200 rounded-lg px-3 py-2">
                  <span className="min-w-0 truncate">{u.fullName || 'Customer'} <span className="text-zinc-500 tabular-nums">{u.email}</span></span>
                  <button type="button" disabled={busy} onClick={() => run(() => api.patch(`/api/v2/admin/crm/deals/${deal.id}`, { userId: u.id }), 'Deal linked to the account.')} className={secondaryBtn}>Link</button>
                </div>
              ))}
            </div>
          )}
        </Panel>

        {/* Composer + timeline */}
        <div className="flex flex-col gap-3 min-w-0">
          {canEdit && (
            <Panel title="Log activity">
              <form onSubmit={addLog} className="space-y-2 text-xs">
                <div className="flex flex-wrap gap-1" role="group" aria-label="Activity type">
                  {(['note', 'call', 'email', 'meeting'] as const).map((t) => (
                    <button key={t} type="button" aria-pressed={log.type === t} onClick={() => setLog({ ...log, type: t })} className={`px-3 py-1 rounded-lg border cursor-pointer ${log.type === t ? 'bg-black text-white border-black font-semibold' : 'border-zinc-200 text-zinc-700 hover:border-zinc-400'}`}>{t === 'note' ? 'Note' : `Log ${LOG_LABEL[t].toLowerCase()}`}</button>
                  ))}
                </div>
                {log.type === 'call' && (
                  <div className="flex flex-wrap gap-1" role="group" aria-label="Call outcome">
                    {CALL_OUTCOMES.map((o) => (
                      <button key={o.key} type="button" aria-pressed={log.outcome === o.key} onClick={() => setLog({ ...log, outcome: o.key })} className={`px-2 py-1 rounded-lg border text-[11px] cursor-pointer ${log.outcome === o.key ? 'border-black text-black font-semibold bg-zinc-100' : 'border-zinc-200 text-zinc-600'}`}>{o.label}</button>
                    ))}
                  </div>
                )}
                <textarea aria-label="Activity text" value={log.body} onChange={(e) => setLog({ ...log, body: e.target.value })} rows={3} maxLength={2000} placeholder={log.type === 'call' ? 'What was said, what they need, next step…' : log.type === 'email' ? 'What you sent or what they replied' : log.type === 'meeting' ? 'Who attended, what was agreed' : 'Anything the team should know'} className={fieldClass} />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-zinc-500">Saving marks the deal as contacted now.</span>
                  <button type="submit" className={primaryBtn} disabled={busy || (log.type === 'call' ? !log.outcome : !log.body.trim())}>Save {LOG_LABEL[log.type].toLowerCase()}</button>
                </div>
              </form>
            </Panel>
          )}
          <Panel title="Timeline" actions={
            <div className="flex rounded-lg border border-zinc-200 overflow-hidden text-[11px]" role="group" aria-label="Timeline filter">
              {([['all', 'All'], ['notes', 'Notes & calls'], ['stage', 'Stage changes']] as const).map(([k, l]) => (
                <button key={k} type="button" aria-pressed={timelineFilter === k} onClick={() => setTimelineFilter(k)} className={`px-2.5 py-1 cursor-pointer ${timelineFilter === k ? 'bg-black text-white font-semibold' : 'text-zinc-700'}`}>{l}</button>
              ))}
            </div>
          }>
            {timeline.length === 0 ? <p className="text-xs text-zinc-500">Nothing here yet.</p> : (
              <ol className="space-y-3">
                {timeline.map((a) => (
                  <li key={a.id} className="flex gap-3 text-xs">
                    <span className="mt-1 h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: a.toStage ? STAGE_COLOR[a.toStage as Stage] || '#a1a1aa' : a.type === 'call' ? '#16a34a' : a.type === 'note' ? '#09090b' : '#a1a1aa' }} />
                    <div className="min-w-0">
                      <div className="text-[11px] text-zinc-500">{fmtDateTime(a.createdAt)} · {a.staffEmail || 'automatic'} · <span className="uppercase font-mono text-[10px]">{LOG_LABEL[a.type] || (a.type === 'stage' || a.type === 'system' ? 'stage' : a.type.replace('_', ' '))}</span></div>
                      <div className="text-zinc-900 whitespace-pre-wrap break-words">
                        {a.toStage ? <strong className="text-black">{a.fromStage ? `${stageLabel(a.fromStage)} → ` : ''}{stageLabel(a.toStage)}{a.body ? ': ' : ''}</strong> : null}
                        {a.body}
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </div>

        {/* Tasks, invoice, facts */}
        <div className="flex flex-col gap-3 min-w-0 lg:col-span-2 xl:col-span-1">
          <Panel title={`Open tasks (${open.length})`} actions={canEdit ? <button type="button" onClick={() => schedule({ dealId: deal.id, title: deal.title })} className="text-[11px] underline text-zinc-700 cursor-pointer">+ Add</button> : undefined}>
            {open.length === 0 ? (
              <p className="text-xs text-red-700">No next step planned. {canEdit && <button type="button" onClick={() => schedule({ dealId: deal.id, title: deal.title })} className="underline cursor-pointer">Schedule one</button>}</p>
            ) : (
              <ul className="space-y-2 text-xs">
                {open.map((a) => {
                  const late = new Date(a.dueAt).getTime() < Date.now();
                  return (
                    <li key={a.id} className={`rounded-lg border px-3 py-2 ${late ? 'border-red-200 bg-red-50' : 'border-zinc-200'}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className={`font-semibold ${late ? 'text-red-700' : 'text-black'}`}>{KIND_LABEL[a.kind] || a.kind} · {relTime(a.dueAt)}</div>
                          <div className="text-[11px] text-zinc-600">{fmtDateTime(a.dueAt)} · {a.staffName || 'staff'}</div>
                          {a.note && <div className="text-[11px] text-zinc-700 break-words">{a.note}</div>}
                        </div>
                        {canEdit && mayChangeTask(a.staffId) && (
                          <div className="relative flex gap-1 shrink-0">
                            <button type="button" disabled={busy} onClick={() => run(() => api.post(`/api/v2/admin/crm/appointments/${a.id}/done`, { done: true }), 'Task done.')} className="px-2 py-1 rounded-lg bg-black text-white font-semibold cursor-pointer">Done</button>
                            <button type="button" onClick={() => setSnoozing(snoozing === a.id ? null : a.id)} aria-expanded={snoozing === a.id} className="px-2 py-1 rounded-lg border border-zinc-200 text-zinc-700 cursor-pointer">Move</button>
                            {snoozing === a.id && (
                              <span className="absolute right-0 top-8 z-20 bg-white border border-zinc-200 rounded-lg shadow-lg p-1 flex flex-col min-w-[140px]">
                                {quickTimes().map((qt) => (
                                  <button key={qt.label} type="button" onClick={() => { setSnoozing(null); run(() => api.patch(`/api/v2/admin/crm/appointments/${a.id}`, { dueAt: new Date(qt.value).toISOString() }), 'Task moved. A new reminder email goes 30 minutes before.'); }} className="text-left px-2 py-1.5 rounded hover:bg-zinc-100 cursor-pointer">{qt.label}</button>
                                ))}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {closed.length > 0 && <p className="text-[11px] text-zinc-500 mt-2">{closed.length} done earlier (see the timeline).</p>}
          </Panel>

          <Panel title="Invoice">
            <div className="space-y-2 text-xs">
              {deal.invoiceRequests.map((r) => (
                <div key={r.id} className="border border-zinc-200 rounded-lg px-3 py-2 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span><strong className="text-black">{r.planName}</strong>{r.discountPercent ? ` · ${r.discountPercent}% off` : ''}{r.amountInr != null ? ` · ${inr(r.amountInr)}` : ''}</span>
                    <span className="px-2 py-0.5 rounded-full border border-zinc-300 bg-zinc-100 text-[10px] uppercase font-mono text-zinc-800">{r.paymentLink?.status === 'paid' ? 'paid' : r.status}</span>
                  </div>
                  <div className="text-[11px] text-zinc-500">Requested by {r.requestedByEmail} on {fmtDateTime(r.createdAt)}{r.decidedByEmail ? ` · ${r.status} by ${r.decidedByEmail}` : ''}{r.decisionNote ? ` · “${r.decisionNote}”` : ''}</div>
                  {r.status === 'approved' && r.paymentLink && !r.paymentLink.shortUrl && <div className="text-[11px] text-amber-800">Test mode: no real payment link (payment keys are not set on this server).</div>}
                  {r.paymentLink?.shortUrl && (
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="tabular-nums break-all text-zinc-700">{r.paymentLink.shortUrl}</span>
                      <button type="button" onClick={() => navigator.clipboard?.writeText(r.paymentLink!.shortUrl!).then(() => notify('Payment link copied.')).catch(() => {})} className="underline cursor-pointer">Copy</button>
                    </div>
                  )}
                  {r.status === 'pending' && canEdit && <button type="button" disabled={busy} onClick={() => run(() => api.post(`/api/v2/admin/crm/invoice-requests/${r.id}/cancel`, {}), 'Invoice request cancelled.')} className="text-[11px] underline text-zinc-600 cursor-pointer">Cancel request</button>}
                </div>
              ))}
              {canEdit && !pending && (deal.userId ? (
                <form onSubmit={(e) => { e.preventDefault(); run(() => api.post(`/api/v2/admin/crm/deals/${deal.id}/invoice-requests`, { planKey: invoice.planKey, discountPercent: discount, note: invoice.note || undefined, idempotencyKey: invoice.key }), 'Invoice requested. Once an owner, admin or finance approves it, the customer is emailed a proforma invoice with a payment link.').then((ok) => ok && setInvoice({ planKey: invoice.planKey, discountPercent: '0', note: '', key: newRequestKey() })); }} className="grid grid-cols-2 gap-2">
                  <select aria-label="Plan" value={invoice.planKey} onChange={(e) => setInvoice({ ...invoice, planKey: e.target.value })} className={`${fieldClass} col-span-2`}>
                    {plans.filter((p) => !p.customerUserId || p.customerUserId === deal.userId).map((p) => <option key={p.key} value={p.key}>{p.name} · {inr(p.priceInr)}</option>)}
                  </select>
                  <label className="flex items-center gap-2"><span className="text-zinc-600 shrink-0">Discount %</span><input aria-label="Discount percent" type="number" min={0} max={100} step={1} value={invoice.discountPercent} onChange={(e) => setInvoice({ ...invoice, discountPercent: e.target.value })} className={fieldClass} /></label>
                  <button type="submit" className={primaryBtn} disabled={busy}>Request invoice</button>
                  <input aria-label="Invoice note" value={invoice.note} onChange={(e) => setInvoice({ ...invoice, note: e.target.value })} placeholder="Note for the approver (optional)" maxLength={1000} className={`${fieldClass} col-span-2`} />
                  {selectedPlan && <p className="col-span-2 text-[11px] text-zinc-500">The customer pays about {inr(Math.max(1, Math.round(selectedPlan.priceInr * (1 - discount / 100))))}; the server computes the final price from the plan. Discounts above the approver’s limit are refused.</p>}
                </form>
              ) : <p className="text-[11px] text-zinc-500">Link the deal to the customer’s account (Details) to request an invoice.</p>)}
            </div>
          </Panel>

          <Panel title="Key facts">
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
              <dt className="text-zinc-600">Owner</dt><dd className="flex items-center gap-1.5"><Avatar name={deal.ownerName} />{deal.ownerName || 'Nobody'}</dd>
              <dt className="text-zinc-600">Stage chance</dt><dd className="tabular-nums">{STAGE_PROBABILITY[deal.stage]}%</dd>
              <dt className="text-zinc-600">Weighted value</dt><dd className="tabular-nums">{deal.valueInr != null ? inr(Math.round((deal.valueInr * STAGE_PROBABILITY[deal.stage]) / 100)) : '—'}</dd>
              <dt className="text-zinc-600">Last activity</dt><dd>{deal.lastActivityAt ? relTime(deal.lastActivityAt) : 'never contacted'}</dd>
              <dt className="text-zinc-600">In this stage</dt><dd>{days} day{days === 1 ? '' : 's'}</dd>
              <dt className="text-zinc-600">Industry</dt><dd>{deal.industry || '—'}</dd>
              {deal.renewalDueAt && <><dt className="text-zinc-600">Plan ends</dt><dd>{fmtDate(deal.renewalDueAt)}</dd></>}
            </dl>
          </Panel>

          {canDelete && !deal.userId && (
            <div className="text-xs">
              {!confirmDelete ? (
                <button type="button" onClick={() => setConfirmDelete(true)} className="inline-flex items-center gap-1 text-[11px] text-red-700 underline cursor-pointer"><Trash2 className="h-3 w-3" /> Erase this prospect (data deletion request)</button>
              ) : (
                <div className="space-y-2 border border-red-200 bg-red-50 rounded-lg p-3">
                  <p className="text-[11px] text-red-800">Deletes the deal, its timeline and the website lead it came from. This cannot be undone.</p>
                  <input aria-label="Reason for erasure" value={deleteReason} onChange={(e) => setDeleteReason(e.target.value)} placeholder="Reason (e.g. erasure request by email on 1 Dec)" maxLength={500} className={fieldClass} />
                  <div className="flex gap-2 justify-end">
                    <button type="button" onClick={() => setConfirmDelete(false)} className={secondaryBtn}>Keep</button>
                    <button type="button" disabled={busy || deleteReason.trim().length < 3} className={dangerBtn} onClick={async () => {
                      try {
                        setBusy(true);
                        await adminFetch(`/api/v2/admin/crm/deals/${deal.id}`, { method: 'DELETE', body: JSON.stringify({ reason: deleteReason.trim() }) });
                        notify('Prospect erased.');
                        go('/crm/pipeline');
                      } catch (err: any) {
                        setError(err?.message || 'Could not delete');
                      } finally {
                        setBusy(false);
                      }
                    }}>Erase</button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <LostDialog target={lostOpen ? deal : null} onClose={() => setLostOpen(false)} onConfirm={(reason) => { setLostOpen(false); move('lost', reason); }} />
    </div>
  );
};
