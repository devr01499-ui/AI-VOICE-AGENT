/**
 * In-console reminder pop-ups (Zoho-style): on every admin page, a task of mine that is due within
 * 10 minutes (or became overdue in the last 2 hours) pops up bottom-right with Done / Snooze /
 * Open. Dismissed pop-ups stay away for that due time (a snoozed task pops up again later).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { adminFetch } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';
import { Appointment, KIND_LABEL, relTime } from '../../lib/crm';
import { BellRing, X } from 'lucide-react';

const SEEN_KEY = 'claritiy_admin_crm_dismissed';
const seen = (): Record<string, true> => { try { return JSON.parse(sessionStorage.getItem(SEEN_KEY) || '{}'); } catch { return {}; } };
const keyOf = (a: Appointment) => `${a.id}@${a.dueAt}`;

export const ReminderPopups: React.FC<{ onOpenDeal: (dealId: string) => void; enabled: boolean; canEdit: boolean }> = ({ onOpenDeal, enabled, canEdit }) => {
  const [due, setDue] = useState<Appointment[]>([]);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    try {
      const res = await adminFetch<{ data: Appointment[] }>('/api/v2/admin/crm/appointments/mine');
      const now = Date.now();
      const dismissed = seen();
      setDue(res.data.filter((a) => {
        const t = new Date(a.dueAt).getTime();
        return !a.doneAt && t - now <= 10 * 60_000 && now - t <= 2 * 3_600_000 && !dismissed[keyOf(a)];
      }).slice(0, 3));
    } catch { /* a hint only: the CRM pages show errors */ }
  }, []);
  useEffect(() => {
    if (!enabled) return;
    check();
    const t = setInterval(check, 60_000);
    return () => clearInterval(t);
  }, [enabled, check]);

  const dismiss = (a: Appointment) => {
    const s = seen();
    s[keyOf(a)] = true;
    sessionStorage.setItem(SEEN_KEY, JSON.stringify(s));
    setDue((d) => d.filter((x) => x.id !== a.id));
  };
  const act = async (a: Appointment, body: { done?: boolean; snoozeMin?: number }) => {
    try {
      setError(null);
      if (body.done) await adminFetch(`/api/v2/admin/crm/appointments/${a.id}/done`, { method: 'POST', body: JSON.stringify({ done: true }) });
      else await adminFetch(`/api/v2/admin/crm/appointments/${a.id}`, { method: 'PATCH', body: JSON.stringify({ dueAt: new Date(Date.now() + (body.snoozeMin || 10) * 60_000).toISOString() }) });
      setDue((d) => d.filter((x) => x.id !== a.id));
    } catch (err: any) {
      setError(err?.message || 'Could not update the task');
    }
  };

  if (!enabled || due.length === 0) return null;
  return (
    <div className="fixed bottom-4 right-4 z-40 flex flex-col gap-2 w-[340px] max-w-[calc(100vw-2rem)]" aria-live="polite">
      {due.map((a) => {
        const late = new Date(a.dueAt).getTime() < Date.now();
        return (
          <div key={a.id} role="alertdialog" aria-label={`Reminder: ${KIND_LABEL[a.kind] || a.kind} with ${a.deal?.title}`} className={`bg-white border rounded-xl shadow-xl p-3 text-xs ${late ? 'border-red-300' : 'border-zinc-300'}`}>
            <div className="flex items-start gap-2">
              <BellRing className={`h-4 w-4 shrink-0 mt-0.5 ${late ? 'text-red-700' : 'text-black'}`} />
              <div className="min-w-0 flex-1">
                <div className={`font-semibold ${late ? 'text-red-700' : 'text-black'}`}>{KIND_LABEL[a.kind] || a.kind} · {a.deal?.title}</div>
                <div className="text-[11px] text-zinc-600">{late ? `Overdue ${relTime(a.dueAt)}` : `Due ${relTime(a.dueAt)}`} · {fmtDateTime(a.dueAt)}{a.deal?.phone ? ` · ${a.deal.phone}` : ''}</div>
                {a.note && <div className="text-[11px] text-zinc-700 truncate">{a.note}</div>}
              </div>
              <button type="button" onClick={() => dismiss(a)} aria-label="Dismiss" className="p-0.5 rounded text-zinc-500 hover:text-black cursor-pointer"><X className="h-3.5 w-3.5" /></button>
            </div>
            {error && <div className="text-[11px] text-red-700 mt-1">{error}</div>}
            <div className="flex flex-wrap gap-1.5 mt-2 justify-end">
              {a.deal?.phone && <a href={`tel:${a.deal.phone}`} className="px-2 py-1 rounded-lg border border-zinc-200 text-zinc-700">Call</a>}
              <button type="button" onClick={() => { dismiss(a); onOpenDeal(a.dealId); }} className="px-2 py-1 rounded-lg border border-zinc-200 text-zinc-700 cursor-pointer">Open</button>
              {canEdit && <button type="button" onClick={() => act(a, { snoozeMin: 15 })} className="px-2 py-1 rounded-lg border border-zinc-200 text-zinc-700 cursor-pointer">Snooze 15 min</button>}
              {canEdit && <button type="button" onClick={() => act(a, { done: true })} className="px-2 py-1 rounded-lg bg-black text-white font-semibold cursor-pointer">Done</button>}
            </div>
          </div>
        );
      })}
    </div>
  );
};
