import React, { useCallback, useEffect, useState } from 'react';
import { adminFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { fmtDate, fmtDateTime, inr } from '../lib/format';
import { Dialog, ErrorNote, SuccessNote, fieldClass, labelClass, primaryBtn, secondaryBtn } from '../components/Dialog';
import { DealDrawer } from '../components/crm/DealDrawer';
import { InvoiceApprovals, MyReminders } from '../components/crm/CrmPanels';
import {
  Appointment, Card, Column, CrmStaff, InvoiceRequest, KIND_LABEL, SOURCE_LABEL, STAGES, STAGE_HINT, STAGE_LABEL, Stage, Stats,
} from '../lib/crm';
import { CalendarClock, Plus, RefreshCw, Search, SquareKanban } from 'lucide-react';

const Tile: React.FC<{ label: string; value: string; sub?: string; warn?: boolean }> = ({ label, value, sub, warn }) => (
  <div className={`bg-zinc-950 border rounded-2xl p-3.5 min-w-0 ${warn ? 'border-red-800/60' : 'border-zinc-800'}`}>
    <div className="text-[10px] font-mono uppercase text-zinc-400">{label}</div>
    <div className={`text-lg font-bold font-mono mt-1 ${warn ? 'text-red-300' : 'text-white'}`}>{value}</div>
    {sub && <div className="text-[10px] text-zinc-500 mt-0.5">{sub}</div>}
  </div>
);

const NEW_CARD = { title: '', contactName: '', company: '', phone: '', email: '', stage: 'lead', valueInr: '' };

export const CrmPage: React.FC<{ onSelectCustomer?: (id: string) => void }> = ({ onSelectCustomer }) => {
  const { staff, hasPermission } = useAuth();
  const canEdit = hasPermission('crm:edit');
  const canApprove = hasPermission('crm:invoice_approve');
  const [columns, setColumns] = useState<Column[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [reminders, setReminders] = useState<Appointment[]>([]);
  const [approvals, setApprovals] = useState<InvoiceRequest[]>([]);
  const [staffList, setStaffList] = useState<CrmStaff[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [openDeal, setOpenDeal] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [mine, setMine] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newCard, setNewCard] = useState(NEW_CARD);
  const [addError, setAddError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lostTarget, setLostTarget] = useState<Card | null>(null);
  const [lostReason, setLostReason] = useState('');
  const [dragOver, setDragOver] = useState<Stage | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 350);
    return () => clearTimeout(t);
  }, [searchInput]);

  const load = useCallback(async () => {
    try {
      setError(null);
      const qs = new URLSearchParams();
      if (search) qs.set('q', search);
      if (mine) qs.set('owner', 'me');
      const [board, st, mineRes, appr] = await Promise.all([
        adminFetch<{ data: Column[] }>(`/api/v2/admin/crm/board?${qs.toString()}`),
        adminFetch<{ data: Stats }>(`/api/v2/admin/crm/stats`),
        adminFetch<{ data: Appointment[] }>(`/api/v2/admin/crm/appointments/mine`),
        canApprove ? adminFetch<{ data: InvoiceRequest[] }>(`/api/v2/admin/crm/invoice-requests?status=pending`) : Promise.resolve({ data: [] as InvoiceRequest[] }),
      ]);
      setColumns(board.data);
      setStats(st.data);
      setReminders(mineRes.data);
      setApprovals(appr.data);
    } catch (err: any) {
      setError(err?.message || 'Could not load the CRM');
    } finally {
      setLoading(false);
    }
  }, [search, mine, canApprove]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    adminFetch<{ data: CrmStaff[] }>(`/api/v2/admin/crm/staff`).then((r) => setStaffList(r.data)).catch(() => {});
  }, []);
  // Keep reminders and the board fresh while the page is open.
  useEffect(() => {
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  /** Optimistic move; the server refuses a card someone else moved meanwhile (then we reload). */
  const moveCard = async (card: Card, to: Stage, lost?: string) => {
    if (card.stage === to) return;
    const before = columns;
    setColumns((cols) => cols.map((c) => {
      if (c.stage === card.stage) return { ...c, total: c.total - 1, cards: c.cards.filter((x) => x.id !== card.id) };
      if (c.stage === to) return { ...c, total: c.total + 1, cards: [{ ...card, stage: to }, ...c.cards] };
      return c;
    }));
    try {
      setError(null);
      await adminFetch(`/api/v2/admin/crm/deals/${card.id}/move`, { method: 'POST', body: JSON.stringify({ stage: to, fromStage: card.stage, lostReason: lost }) });
      setNotice(`“${card.title}” moved to ${STAGE_LABEL[to]}.`);
      load();
    } catch (err: any) {
      setColumns(before);
      setError(err?.message || 'Could not move the card');
      if (err?.code === 'STAGE_CHANGED') load();
    }
  };

  const onDrop = (to: Stage, e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(null);
    const id = e.dataTransfer.getData('text/plain');
    const card = columns.flatMap((c) => c.cards).find((x) => x.id === id);
    if (!card || card.stage === to) return;
    if (to === 'lost') { setLostTarget(card); setLostReason(''); return; }
    moveCard(card, to);
  };

  const addCard = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setBusy(true);
      setAddError(null);
      const body: Record<string, unknown> = { title: newCard.title, stage: newCard.stage };
      for (const k of ['contactName', 'company', 'phone', 'email'] as const) if (newCard[k].trim()) body[k] = newCard[k].trim();
      if (newCard.valueInr !== '') body.valueInr = Number(newCard.valueInr);
      const res = await adminFetch<{ data: { id: string } }>(`/api/v2/admin/crm/deals`, { method: 'POST', body: JSON.stringify(body) });
      setAdding(false);
      setNewCard(NEW_CARD);
      setNotice('Card added.');
      await load();
      setOpenDeal(res.data.id);
    } catch (err: any) {
      setAddError(err?.message || 'Could not add the card');
    } finally {
      setBusy(false);
    }
  };

  const remindersDue = (stats?.myAppointmentsOverdue || 0) + (stats?.myAppointmentsToday || 0);

  return (
    <div className="space-y-5 min-w-0">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-white flex items-center gap-2"><SquareKanban className="h-5 w-5" /> Sales CRM</h1>
          <p className="text-xs text-zinc-400 mt-1">New sign-ups and website leads arrive by themselves. Drag a card to move it, or open it to add notes, reminders and invoice requests. Times in IST.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative">
            <span className="sr-only">Search cards</span>
            <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Name, company, email, phone" maxLength={100} className="pl-8 pr-3 py-2 bg-black border border-zinc-800 rounded-xl text-xs text-white placeholder-zinc-500 w-56" />
          </label>
          <div className="flex rounded-xl border border-zinc-800 overflow-hidden text-xs" role="group" aria-label="Whose cards">
            <button type="button" aria-pressed={!mine} onClick={() => setMine(false)} className={`px-3 py-2 cursor-pointer ${!mine ? 'bg-white text-black font-semibold' : 'text-zinc-300'}`}>All cards</button>
            <button type="button" aria-pressed={mine} onClick={() => setMine(true)} className={`px-3 py-2 cursor-pointer ${mine ? 'bg-white text-black font-semibold' : 'text-zinc-300'}`}>My cards</button>
          </div>
          <button type="button" onClick={() => load()} aria-label="Refresh" className="p-2 rounded-xl border border-zinc-800 text-zinc-300 hover:text-white cursor-pointer"><RefreshCw className="h-3.5 w-3.5" /></button>
          {canEdit && (
            <button type="button" onClick={() => { setAdding(true); setAddError(null); }} className={`${primaryBtn} flex items-center gap-1`}><Plus className="h-3.5 w-3.5" /> Add card</button>
          )}
        </div>
      </div>

      <SuccessNote message={notice} />
      <ErrorNote message={error} />

      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3" aria-label="Sales numbers">
          <Tile label="Open deals" value={stats.openDeals.toLocaleString('en-IN')} sub={`${stats.byStage.demo} in demo · ${stats.byStage.follow_up} follow-up`} />
          <Tile label="Sign-ups, 7 days" value={stats.signupsLast7Days.toLocaleString('en-IN')} sub={`${stats.byStage.signup} on the board`} />
          <Tile label="Won this month" value={stats.wonThisMonth.toLocaleString('en-IN')} sub={stats.wonValueThisMonthInr ? `${inr(stats.wonValueThisMonthInr)} expected value` : 'IST calendar month'} />
          <Tile label="Win rate, 90 days" value={stats.winRate90Days == null ? '—' : `${stats.winRate90Days}%`} sub="won ÷ (won + lost)" />
          <Tile label="Renewals due" value={stats.renewalsDue.toLocaleString('en-IN')} sub="plan ends within 10 days" />
          <Tile label="My reminders" value={remindersDue.toLocaleString('en-IN')} sub={`${stats.myAppointmentsOverdue} overdue · ${stats.myAppointmentsToday} today`} warn={stats.myAppointmentsOverdue > 0} />
        </div>
      )}

      <div className={`grid grid-cols-1 ${canApprove ? 'xl:grid-cols-2' : ''} gap-4`}>
        <MyReminders items={reminders} onOpen={setOpenDeal} onChanged={load} />
        {canApprove && (
          <InvoiceApprovals items={approvals} myStaffId={staff?.id} myRole={staff?.role} onOpen={setOpenDeal} onChanged={(msg) => { setNotice(msg); load(); }} />
        )}
      </div>

      {/* Board */}
      {loading && columns.length === 0 ? (
        <div className="text-xs text-zinc-500 py-10 text-center">Loading the board…</div>
      ) : (
        <div className="overflow-x-auto pb-2 -mx-1" aria-label="Sales board">
          <div className="flex gap-3 px-1 min-w-max">
            {STAGES.map((stage) => {
              const col = columns.find((c) => c.stage === stage) || { stage, total: 0, cards: [] };
              return (
                <section
                  key={stage}
                  aria-label={STAGE_LABEL[stage]}
                  onDragOver={(e) => { if (canEdit) { e.preventDefault(); setDragOver(stage); } }}
                  onDragLeave={() => setDragOver((s) => (s === stage ? null : s))}
                  onDrop={(e) => canEdit && onDrop(stage, e)}
                  className={`w-[264px] shrink-0 rounded-2xl border p-2.5 flex flex-col max-h-[70vh] ${dragOver === stage ? 'border-white bg-zinc-900' : 'border-zinc-800 bg-zinc-950'}`}
                >
                  <header className="px-1 pb-2">
                    <div className="flex items-center justify-between">
                      <h2 className="text-xs font-semibold text-white">{STAGE_LABEL[stage]}</h2>
                      <span className="text-[10px] font-mono text-zinc-400 bg-zinc-900 border border-zinc-800 rounded-full px-2 py-0.5">{col.total}</span>
                    </div>
                    <p className="text-[10px] text-zinc-500 mt-0.5">{STAGE_HINT[stage]}</p>
                  </header>
                  <div className="space-y-2 overflow-y-auto pr-0.5 flex-1">
                    {col.cards.length === 0 && <p className="text-[11px] text-zinc-600 px-1 py-4 text-center">No cards</p>}
                    {col.cards.map((card) => {
                      const due = card.nextAppointment ? new Date(card.nextAppointment.dueAt).getTime() : null;
                      return (
                        <article
                          key={card.id}
                          draggable={canEdit}
                          onDragStart={(e) => { e.dataTransfer.setData('text/plain', card.id); e.dataTransfer.effectAllowed = 'move'; }}
                          className="bg-black border border-zinc-800 hover:border-zinc-600 rounded-xl p-2.5 text-xs cursor-pointer"
                        >
                          <button type="button" onClick={() => setOpenDeal(card.id)} className="w-full text-left min-w-0 cursor-pointer">
                            <div className="font-semibold text-white break-words">{card.title}</div>
                            {(card.contactName || card.company) && <div className="text-[11px] text-zinc-400 truncate">{[card.contactName, card.company].filter((x) => x && x !== card.title).join(' · ')}</div>}
                            <div className="flex flex-wrap gap-1 mt-1.5">
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-400">{SOURCE_LABEL[card.source] || card.source}</span>
                              {card.account && card.account.plan !== 'free' && <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-950/40 border border-emerald-800/50 text-emerald-300">Paid plan</span>}
                              {card.invoicePending && <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-950/40 border border-amber-800/50 text-amber-300">Invoice pending</span>}
                              {card.valueInr ? <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300">{inr(card.valueInr)}</span> : null}
                            </div>
                            {card.nextAppointment && (
                              <div className={`flex items-center gap-1 mt-1.5 text-[10px] ${due !== null && due < Date.now() ? 'text-red-300' : 'text-zinc-400'}`}>
                                <CalendarClock className="h-3 w-3" /> {KIND_LABEL[card.nextAppointment.kind] || card.nextAppointment.kind} · {fmtDateTime(card.nextAppointment.dueAt)}
                              </div>
                            )}
                            {stage === 'renewal' && card.renewalDueAt && <div className="text-[10px] text-amber-300 mt-1">Plan ends {fmtDate(card.renewalDueAt)}</div>}
                            {stage === 'lost' && card.lostReason && <div className="text-[10px] text-zinc-500 mt-1 truncate">Lost: {card.lostReason}</div>}
                            <div className="text-[10px] text-zinc-600 mt-1">{card.ownerName ? `Owner: ${card.ownerName}` : 'No owner'}</div>
                          </button>
                        </article>
                      );
                    })}
                    {col.total > col.cards.length && <p className="text-[10px] text-zinc-500 text-center py-1">Showing {col.cards.length} of {col.total}. Search to find others.</p>}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      )}

      <DealDrawer dealId={openDeal} staffList={staffList} onClose={() => setOpenDeal(null)} onChanged={load} onOpenCustomer={onSelectCustomer} />

      <Dialog open={adding} onClose={() => { if (!busy) setAdding(false); }} title="Add a card" description="For a prospect you met outside the website (call, event, referral). Sign-ups and website leads are added automatically.">
        <ErrorNote message={addError} />
        <form onSubmit={addCard} className="space-y-3">
          <label className="block"><span className={labelClass}>Name / business (required)</span><input value={newCard.title} onChange={(e) => setNewCard({ ...newCard, title: e.target.value })} maxLength={120} required className={fieldClass} /></label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label><span className={labelClass}>Contact person</span><input value={newCard.contactName} onChange={(e) => setNewCard({ ...newCard, contactName: e.target.value })} maxLength={120} className={fieldClass} /></label>
            <label><span className={labelClass}>Company</span><input value={newCard.company} onChange={(e) => setNewCard({ ...newCard, company: e.target.value })} maxLength={160} className={fieldClass} /></label>
            <label><span className={labelClass}>Phone</span><input value={newCard.phone} onChange={(e) => setNewCard({ ...newCard, phone: e.target.value })} maxLength={32} inputMode="tel" placeholder="98765 43210" className={fieldClass} /></label>
            <label><span className={labelClass}>Email</span><input type="email" value={newCard.email} onChange={(e) => setNewCard({ ...newCard, email: e.target.value })} maxLength={254} className={fieldClass} /></label>
            <label><span className={labelClass}>Stage</span>
              <select value={newCard.stage} onChange={(e) => setNewCard({ ...newCard, stage: e.target.value })} className={fieldClass}>
                {(['lead', 'demo', 'follow_up'] as Stage[]).map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
              </select>
            </label>
            <label><span className={labelClass}>Expected value (INR)</span><input type="number" min={0} step={1} value={newCard.valueInr} onChange={(e) => setNewCard({ ...newCard, valueInr: e.target.value })} className={fieldClass} /></label>
          </div>
          <p className="text-[11px] text-zinc-500">Only add people who agreed to be contacted. Prospect cards are deleted 12 months after their last change.</p>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAdding(false)} className={secondaryBtn} disabled={busy}>Cancel</button>
            <button type="submit" className={primaryBtn} disabled={busy || newCard.title.trim().length < 2}>{busy ? 'Adding…' : 'Add card'}</button>
          </div>
        </form>
      </Dialog>

      <Dialog open={lostTarget !== null} onClose={() => setLostTarget(null)} title={`Mark “${lostTarget?.title}” as lost?`} description="The reason helps the team learn why deals are lost.">
        <form onSubmit={(e) => { e.preventDefault(); if (lostTarget) moveCard(lostTarget, 'lost', lostReason.trim()); setLostTarget(null); }} className="space-y-3">
          <label className="block"><span className={labelClass}>Reason (required)</span><input autoFocus value={lostReason} onChange={(e) => setLostReason(e.target.value)} maxLength={300} placeholder="e.g. price, chose another vendor, no budget this year" className={fieldClass} /></label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setLostTarget(null)} className={secondaryBtn}>Cancel</button>
            <button type="submit" className={primaryBtn} disabled={lostReason.trim().length < 3}>Mark lost</button>
          </div>
        </form>
      </Dialog>
    </div>
  );
};
