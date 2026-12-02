/** Dialogs used from several CRM screens: new deal (with duplicate check), schedule a task, mark lost. */
import React, { useEffect, useState } from 'react';
import { adminFetch } from '../../lib/api';
import { Dialog, ErrorNote, fieldClass, labelClass, primaryBtn, secondaryBtn } from '../Dialog';
import {
  CrmStaff, Duplicate, INDUSTRIES, KINDS, KIND_LABEL, LEAD_SOURCES, LEAD_SOURCE_LABEL, RATINGS, RATING_LABEL, Stage, STAGE_LABEL, inOneHourLocal, quickTimes, stageLabel,
} from '../../lib/crm';

/** Same email/phone already on the board: name the cards so staff can open them instead. */
export const DuplicateWarning: React.FC<{ items: Duplicate[]; onOpen: (id: string) => void }> = ({ items, onOpen }) =>
  items.length ? (
    <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
      <p className="font-semibold">Possible duplicate: a card with this email or phone already exists.</p>
      {items.map((d) => (
        <button key={d.id} type="button" onClick={() => onOpen(d.id)} className="block text-left underline cursor-pointer">
          {d.title} · {stageLabel(d.stage)}{d.phone ? ` · ${d.phone}` : ''}{d.email ? ` · ${d.email}` : ''}
        </button>
      ))}
    </div>
  ) : null;

const EMPTY = { title: '', contactName: '', company: '', phone: '', email: '', stage: 'lead', valueInr: '', leadSource: '', rating: '', expectedCloseAt: '', industry: '', nextStep: '', ownerStaffId: '' };

export const NewDealDialog: React.FC<{
  open: boolean;
  staffList: CrmStaff[];
  onClose: () => void;
  onCreated: (id: string) => void;
  onOpenDeal: (id: string) => void;
}> = ({ open, staffList, onClose, onCreated, onOpenDeal }) => {
  const [f, setF] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dupes, setDupes] = useState<Duplicate[]>([]);

  useEffect(() => { if (open) { setF(EMPTY); setError(null); setDupes([]); } }, [open]);

  // Live duplicate check while typing email / phone (server normalises the phone).
  useEffect(() => {
    if (!open) return;
    const email = f.email.trim();
    const phone = f.phone.trim();
    if (email.length < 6 && phone.replace(/\D/g, '').length < 10) { setDupes([]); return; }
    const t = setTimeout(() => {
      const qs = new URLSearchParams();
      if (email) qs.set('email', email);
      if (phone) qs.set('phone', phone);
      adminFetch<{ data: Duplicate[] }>(`/api/v2/admin/crm/duplicates?${qs.toString()}`).then((r) => setDupes(r.data)).catch(() => setDupes([]));
    }, 400);
    return () => clearTimeout(t);
  }, [open, f.email, f.phone]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setBusy(true);
      setError(null);
      const body: Record<string, unknown> = { title: f.title, stage: f.stage };
      for (const k of ['contactName', 'company', 'phone', 'email', 'leadSource', 'rating', 'expectedCloseAt', 'industry', 'nextStep', 'ownerStaffId'] as const) if (f[k].trim()) body[k] = f[k].trim();
      if (f.valueInr !== '') body.valueInr = Number(f.valueInr);
      if (dupes.length) body.allowDuplicate = true; // the person saw the warning and chose to save
      const res = await adminFetch<{ data: { id: string } }>('/api/v2/admin/crm/deals', { method: 'POST', body: JSON.stringify(body) });
      onCreated(res.data.id);
    } catch (err: any) {
      if (err?.code === 'DUPLICATE' && Array.isArray(err?.data?.duplicates)) setDupes(err.data.duplicates);
      setError(err?.message || 'Could not add the deal');
    } finally {
      setBusy(false);
    }
  };

  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Dialog open={open} onClose={() => { if (!busy) onClose(); }} title="New deal" description="For a prospect you met outside the website (call, event, referral). Sign-ups and website leads arrive by themselves." wide>
      <ErrorNote message={error} />
      <form onSubmit={save} className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className="sm:col-span-2"><span className={labelClass}>Deal / business name *</span><input autoFocus value={f.title} onChange={set('title')} maxLength={120} required className={fieldClass} /></label>
          <label><span className={labelClass}>Stage</span>
            <select value={f.stage} onChange={set('stage')} className={fieldClass}>
              {(['lead', 'demo', 'follow_up', 'invoice'] as Stage[]).map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
            </select>
          </label>
          <label><span className={labelClass}>Contact person</span><input value={f.contactName} onChange={set('contactName')} maxLength={120} className={fieldClass} /></label>
          <label><span className={labelClass}>Phone</span><input value={f.phone} onChange={set('phone')} maxLength={32} inputMode="tel" placeholder="98765 43210" className={fieldClass} /></label>
          <label><span className={labelClass}>Email</span><input type="email" value={f.email} onChange={set('email')} maxLength={254} className={fieldClass} /></label>
          <label><span className={labelClass}>Company</span><input value={f.company} onChange={set('company')} maxLength={160} className={fieldClass} /></label>
          <label><span className={labelClass}>Industry</span>
            <input list="crm-industries" value={f.industry} onChange={set('industry')} maxLength={80} className={fieldClass} />
            <datalist id="crm-industries">{INDUSTRIES.map((i) => <option key={i} value={i} />)}</datalist>
          </label>
          <label><span className={labelClass}>Lead source</span>
            <select value={f.leadSource} onChange={set('leadSource')} className={fieldClass}>
              <option value="">Choose…</option>
              {LEAD_SOURCES.map((s) => <option key={s} value={s}>{LEAD_SOURCE_LABEL[s]}</option>)}
            </select>
          </label>
          <label><span className={labelClass}>Expected value (₹)</span><input type="number" min={0} step={1} value={f.valueInr} onChange={set('valueInr')} className={fieldClass} /></label>
          <label><span className={labelClass}>Expected closing date</span><input type="date" value={f.expectedCloseAt} onChange={set('expectedCloseAt')} className={fieldClass} /></label>
          <label><span className={labelClass}>Rating</span>
            <select value={f.rating} onChange={set('rating')} className={fieldClass}>
              <option value="">Not rated</option>
              {RATINGS.map((r) => <option key={r} value={r}>{RATING_LABEL[r]}</option>)}
            </select>
          </label>
          <label className="sm:col-span-2"><span className={labelClass}>Next step</span><input value={f.nextStep} onChange={set('nextStep')} maxLength={200} placeholder="e.g. Demo in Hindi on Friday" className={fieldClass} /></label>
          <label><span className={labelClass}>Owner</span>
            <select value={f.ownerStaffId} onChange={set('ownerStaffId')} className={fieldClass}>
              <option value="">Me</option>
              {staffList.map((s) => <option key={s.id} value={s.id}>{s.name || s.email}</option>)}
            </select>
          </label>
        </div>
        <DuplicateWarning items={dupes} onOpen={onOpenDeal} />
        <p className="text-[11px] text-zinc-500">Only add people who agreed to be contacted. Prospect cards are deleted 12 months after their last change.</p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryBtn} disabled={busy}>Cancel</button>
          <button type="submit" className={primaryBtn} disabled={busy || f.title.trim().length < 2}>{busy ? 'Saving…' : dupes.length ? 'Save anyway' : 'Save deal'}</button>
        </div>
      </form>
    </Dialog>
  );
};

/** Schedule a call / demo / follow-up for a deal (the reminder email goes 30 minutes before). */
export const ScheduleDialog: React.FC<{
  target: { dealId: string; title: string; kind?: string } | null;
  staffList: CrmStaff[];
  onClose: () => void;
  onDone: (msg: string) => void;
}> = ({ target, staffList, onClose, onDone }) => {
  const [kind, setKind] = useState('follow_up');
  const [dueAt, setDueAt] = useState(inOneHourLocal());
  const [staffId, setStaffId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (target) { setKind(target.kind || 'follow_up'); setDueAt(inOneHourLocal()); setStaffId(''); setNote(''); setError(null); }
  }, [target]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!target) return;
    const due = new Date(dueAt);
    if (Number.isNaN(due.getTime())) { setError('Pick a date and time.'); return; }
    try {
      setBusy(true);
      setError(null);
      await adminFetch(`/api/v2/admin/crm/deals/${target.dealId}/appointments`, { method: 'POST', body: JSON.stringify({ kind, dueAt: due.toISOString(), staffId: staffId || undefined, note: note.trim() || undefined }) });
      onDone(`${KIND_LABEL[kind]} scheduled for ${target.title}. A reminder email goes out 30 minutes before.`);
    } catch (err: any) {
      setError(err?.message || 'Could not schedule it');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={target !== null} onClose={() => { if (!busy) onClose(); }} title={`Schedule a task · ${target?.title || ''}`} description="Shows in Activities and the reminder pop-up; an email goes 30 minutes before.">
      <ErrorNote message={error} />
      <form onSubmit={save} className="space-y-3">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Task type">
          {KINDS.map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={`px-2.5 py-1 rounded-lg border text-xs cursor-pointer ${kind === k ? 'bg-black text-white border-black' : 'border-zinc-200 text-zinc-700 hover:border-zinc-400'}`}>{KIND_LABEL[k]}</button>
          ))}
        </div>
        <div>
          <span className={labelClass}>When</span>
          <div className="flex flex-wrap gap-1.5 mb-2">
            {quickTimes().map((q) => (
              <button key={q.label} type="button" onClick={() => setDueAt(q.value)} className={`px-2 py-1 rounded-lg border text-[11px] cursor-pointer ${dueAt === q.value ? 'border-black text-black font-semibold' : 'border-zinc-200 text-zinc-600 hover:border-zinc-400'}`}>{q.label}</button>
            ))}
          </div>
          <input aria-label="Task time" type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} className={fieldClass} />
        </div>
        <label className="block"><span className={labelClass}>Who does it</span>
          <select value={staffId} onChange={(e) => setStaffId(e.target.value)} className={fieldClass}>
            <option value="">Me</option>
            {staffList.map((s) => <option key={s.id} value={s.id}>{s.name || s.email}</option>)}
          </select>
        </label>
        <label className="block"><span className={labelClass}>Note</span><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="What to cover" className={fieldClass} /></label>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryBtn} disabled={busy}>Cancel</button>
          <button type="submit" className={primaryBtn} disabled={busy}>{busy ? 'Saving…' : 'Schedule'}</button>
        </div>
      </form>
    </Dialog>
  );
};

/** Lost needs a reason (reports group them). */
export const LostDialog: React.FC<{ target: { title: string } | null; onClose: () => void; onConfirm: (reason: string) => void }> = ({ target, onClose, onConfirm }) => {
  const [reason, setReason] = useState('');
  useEffect(() => { if (target) setReason(''); }, [target]);
  const quick = ['Price too high', 'Chose another vendor', 'No budget now', 'Not reachable', 'Not a fit'];
  return (
    <Dialog open={target !== null} onClose={onClose} title={`Mark “${target?.title}” as lost?`} description="The reason shows in Reports, so the team learns why deals are lost.">
      <form onSubmit={(e) => { e.preventDefault(); if (reason.trim().length >= 3) onConfirm(reason.trim()); }} className="space-y-3">
        <div className="flex flex-wrap gap-1.5">
          {quick.map((q) => <button key={q} type="button" onClick={() => setReason(q)} className={`px-2 py-1 rounded-lg border text-[11px] cursor-pointer ${reason === q ? 'border-black text-black font-semibold' : 'border-zinc-200 text-zinc-600'}`}>{q}</button>)}
        </div>
        <label className="block"><span className={labelClass}>Reason (required)</span><input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} className={fieldClass} /></label>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryBtn}>Cancel</button>
          <button type="submit" className={primaryBtn} disabled={reason.trim().length < 3}>Mark lost</button>
        </div>
      </form>
    </Dialog>
  );
};
