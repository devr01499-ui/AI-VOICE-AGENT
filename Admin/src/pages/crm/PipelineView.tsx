/**
 * Kanban pipeline (Zoho-style): the six working stages share the full width and height; Won and
 * Lost are slim drop columns at the end (their cards open in the list). Columns scroll on their own.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { adminFetch } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { fmtDate } from '../../lib/format';
import { ErrorNote } from '../../components/Dialog';
import { LostDialog } from '../../components/crm/dialogs';
import { Avatar, FlagChips, RatingDot } from '../../components/crm/ui';
import { BOARD_STAGES, Card, Column, KIND_LABEL, STAGE_COLOR, STAGE_HINT, STAGE_LABEL, STAGE_PROBABILITY, Stage, relTime, shortInr } from '../../lib/crm';
import type { CrmViewProps } from '../CrmPage';
import { CalendarClock, CalendarPlus, Phone } from 'lucide-react';

const sumValue = (cards: Card[]) => cards.reduce((n, c) => n + (c.valueInr || 0), 0);

export const PipelineView: React.FC<CrmViewProps & { onViewStage: (stage: Stage) => void }> = ({ openDeal, schedule, notify, version, onViewStage }) => {
  const { hasPermission } = useAuth();
  const canEdit = hasPermission('crm:edit');
  const [columns, setColumns] = useState<Column[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mine, setMine] = useState(false);
  const [dragOver, setDragOver] = useState<Stage | null>(null);
  const [lostTarget, setLostTarget] = useState<Card | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const res = await adminFetch<{ data: Column[] }>(`/api/v2/admin/crm/board${mine ? '?owner=me' : ''}`);
      setColumns(res.data);
    } catch (err: any) {
      setError(err?.message || 'Could not load the pipeline');
    } finally {
      setLoading(false);
    }
  }, [mine]);
  useEffect(() => { load(); }, [load, version]);
  useEffect(() => {
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  /** Optimistic move; the server refuses a card someone else moved meanwhile (then we reload). */
  const moveCard = async (card: Card, to: Stage, lostReason?: string) => {
    if (card.stage === to) return;
    const before = columns;
    setColumns((cols) => cols.map((c) => {
      if (c.stage === card.stage) return { ...c, total: c.total - 1, cards: c.cards.filter((x) => x.id !== card.id) };
      if (c.stage === to) return { ...c, total: c.total + 1, cards: [{ ...card, stage: to }, ...c.cards] };
      return c;
    }));
    try {
      setError(null);
      await adminFetch(`/api/v2/admin/crm/deals/${card.id}/move`, { method: 'POST', body: JSON.stringify({ stage: to, fromStage: card.stage, lostReason }) });
      notify(`“${card.title}” moved to ${STAGE_LABEL[to]}.`);
    } catch (err: any) {
      setColumns(before);
      setError(err?.message || 'Could not move the card');
      if (err?.code === 'STAGE_CHANGED') load();
    }
  };

  const dropProps = (stage: Stage) => ({
    onDragOver: (e: React.DragEvent) => { if (canEdit) { e.preventDefault(); setDragOver(stage); } },
    onDragLeave: () => setDragOver((s) => (s === stage ? null : s)),
    onDrop: (e: React.DragEvent) => {
      if (!canEdit) return;
      e.preventDefault();
      setDragOver(null);
      const id = e.dataTransfer.getData('text/plain');
      const card = columns.flatMap((c) => c.cards).find((x) => x.id === id);
      if (!card || card.stage === stage) return;
      if (stage === 'lost') { setLostTarget(card); return; }
      moveCard(card, stage);
    },
  });

  const col = (stage: Stage) => columns.find((c) => c.stage === stage) || { stage, total: 0, cards: [] as Card[] };
  const open = BOARD_STAGES.map(col);
  const pipelineValue = open.reduce((n, c) => n + sumValue(c.cards), 0);
  const weighted = open.reduce((n, c) => n + (sumValue(c.cards) * STAGE_PROBABILITY[c.stage]) / 100, 0);

  return (
    <div className="flex flex-col gap-2 flex-1 min-h-0">
      <ErrorNote message={error} />
      <div className="flex flex-wrap items-center gap-2 shrink-0 text-xs">
        <div className="flex rounded-lg border border-zinc-200 overflow-hidden" role="group" aria-label="Whose cards">
          <button type="button" aria-pressed={!mine} onClick={() => setMine(false)} className={`px-3 py-1.5 cursor-pointer ${!mine ? 'bg-black text-white font-semibold' : 'text-zinc-700'}`}>All deals</button>
          <button type="button" aria-pressed={mine} onClick={() => setMine(true)} className={`px-3 py-1.5 cursor-pointer ${mine ? 'bg-black text-white font-semibold' : 'text-zinc-700'}`}>My deals</button>
        </div>
        <span className="text-zinc-700">{open.reduce((n, c) => n + c.total, 0)} open · pipeline <strong className="text-black">{shortInr(pipelineValue)}</strong> · weighted <strong className="text-black">{shortInr(weighted)}</strong></span>
        <span className="text-zinc-500 hidden md:inline">Drag a card to move it. Drop on Won or Lost to close it.</span>
      </div>

      {loading && columns.length === 0 ? (
        <div className="text-xs text-zinc-500 py-10 text-center">Loading the pipeline…</div>
      ) : (
        <div className="flex gap-1.5 flex-1 min-h-0 overflow-x-auto pb-1" aria-label="Sales board">
          {open.map((c) => {
            const value = sumValue(c.cards);
            return (
              <section
                key={c.stage}
                aria-label={STAGE_LABEL[c.stage]}
                {...dropProps(c.stage)}
                className={`flex-1 min-w-[160px] rounded-xl border flex flex-col min-h-[420px] md:min-h-0 ${dragOver === c.stage ? 'border-black bg-zinc-100' : 'border-zinc-200 bg-zinc-50'}`}
                style={{ borderTop: `3px solid ${STAGE_COLOR[c.stage]}` }}
              >
                <header className="px-2.5 pt-2 pb-1.5 shrink-0" title={STAGE_HINT[c.stage]}>
                  <div className="flex items-center justify-between gap-1">
                    <h2 className="text-xs font-semibold text-black truncate">{STAGE_LABEL[c.stage]}</h2>
                    <span className="text-[10px] tabular-nums text-zinc-700 bg-white border border-zinc-200 rounded-full px-1.5">{c.total}</span>
                  </div>
                  <div className="text-[10px] text-zinc-500 tabular-nums">{shortInr(value)}{c.total > c.cards.length ? '+' : ''} · {STAGE_PROBABILITY[c.stage]}%</div>
                </header>
                <div className="flex-1 min-h-0 overflow-y-auto px-1.5 pb-1.5 space-y-1.5">
                  {c.cards.length === 0 && <p className="text-[11px] text-zinc-400 py-6 text-center">No deals</p>}
                  {c.cards.map((card) => <DealCard key={card.id} card={card} canEdit={canEdit} onOpen={openDeal} onSchedule={() => schedule({ dealId: card.id, title: card.title, kind: card.stage === 'renewal' ? 'renewal' : undefined })} />)}
                  {c.total > c.cards.length && (
                    <button type="button" onClick={() => onViewStage(c.stage)} className="w-full text-[10px] text-zinc-600 underline py-1 cursor-pointer">Showing {c.cards.length} of {c.total}: open the list</button>
                  )}
                </div>
              </section>
            );
          })}
          {(['won', 'lost'] as Stage[]).map((stage) => {
            const c = col(stage);
            return (
              <section
                key={stage}
                aria-label={STAGE_LABEL[stage]}
                {...dropProps(stage)}
                className={`w-[84px] shrink-0 rounded-xl border flex flex-col items-center justify-start gap-1 p-2 text-center min-h-[420px] md:min-h-0 ${dragOver === stage ? 'border-black bg-zinc-100' : 'border-dashed border-zinc-300 bg-white'}`}
                style={{ borderTop: `3px solid ${STAGE_COLOR[stage]}` }}
              >
                <h2 className="text-xs font-semibold text-black">{STAGE_LABEL[stage]}</h2>
                <div className="text-lg font-bold tabular-nums text-black">{c.total}</div>
                <div className="text-[10px] text-zinc-500">last 90 days</div>
                {stage === 'won' && <div className="text-[10px] tabular-nums text-zinc-700">{shortInr(sumValue(c.cards))}</div>}
                <button type="button" onClick={() => onViewStage(stage)} className="mt-1 text-[10px] underline text-zinc-700 cursor-pointer">View</button>
                <p className="mt-auto text-[10px] text-zinc-400">Drop here</p>
              </section>
            );
          })}
        </div>
      )}
      <LostDialog target={lostTarget} onClose={() => setLostTarget(null)} onConfirm={(reason) => { if (lostTarget) moveCard(lostTarget, 'lost', reason); setLostTarget(null); }} />
    </div>
  );
};

const DealCard: React.FC<{ card: Card; canEdit: boolean; onOpen: (id: string) => void; onSchedule: () => void }> = ({ card, canEdit, onOpen, onSchedule }) => {
  const next = card.nextAppointment;
  const late = next ? new Date(next.dueAt).getTime() < Date.now() : false;
  const sub = [card.contactName, card.company].filter((x) => x && x !== card.title).join(' · ');
  return (
    <article
      draggable={canEdit}
      onDragStart={(e) => { e.dataTransfer.setData('text/plain', card.id); e.dataTransfer.effectAllowed = 'move'; }}
      className={`group bg-white border rounded-lg p-2 text-xs hover:border-zinc-400 hover:shadow-sm ${card.flags.some((f) => f === 'overdue' || f === 'uncontacted') ? 'border-red-200' : 'border-zinc-200'}`}
    >
      <button type="button" onClick={() => onOpen(card.id)} className="w-full text-left min-w-0 cursor-pointer">
        <div className="flex items-start justify-between gap-1">
          <span className="font-semibold text-black break-words line-clamp-2">{card.title}</span>
          <RatingDot rating={card.rating} />
        </div>
        {sub && <div className="text-[11px] text-zinc-600 truncate">{sub}</div>}
        <div className="flex items-center justify-between gap-1 mt-1 text-[11px]">
          <span className="tabular-nums text-black">{card.valueInr ? shortInr(card.valueInr) : <span className="text-zinc-400">no value</span>}</span>
          {card.expectedCloseAt && <span className={`text-[10px] ${card.flags.includes('close_passed') ? 'text-red-700' : 'text-zinc-500'}`}>close {fmtDate(card.expectedCloseAt)}</span>}
        </div>
        {next ? (
          <div className={`flex items-center gap-1 mt-1 text-[10px] ${late ? 'text-red-700 font-semibold' : 'text-zinc-600'}`}>
            <CalendarClock className="h-3 w-3 shrink-0" /> <span className="truncate">{KIND_LABEL[next.kind] || next.kind} {relTime(next.dueAt)}</span>
          </div>
        ) : null}
        {card.stage === 'renewal' && card.renewalDueAt && <div className="text-[10px] text-amber-800 mt-0.5">Plan ends {fmtDate(card.renewalDueAt)}</div>}
        {card.invoicePending && <div className="text-[10px] text-amber-800 mt-0.5">Invoice waiting for approval</div>}
        {card.flags.filter((f) => f !== 'overdue').length > 0 && <div className="flex flex-wrap gap-1 mt-1"><FlagChips flags={card.flags.filter((f) => f !== 'overdue')} max={1} /></div>}
      </button>
      <div className="flex items-center justify-between gap-1 mt-1.5">
        <span className="flex items-center gap-1 min-w-0 text-[10px] text-zinc-500"><Avatar name={card.ownerName} /> <span className="truncate">{card.lastActivityAt ? relTime(card.lastActivityAt) : 'not contacted'}</span></span>
        <span className="flex items-center gap-0.5 opacity-60 group-hover:opacity-100">
          {card.phone && <a href={`tel:${card.phone}`} title={`Call ${card.phone}`} aria-label={`Call ${card.title}`} className="p-1 rounded hover:bg-zinc-100 text-zinc-700"><Phone className="h-3 w-3" /></a>}
          {canEdit && <button type="button" onClick={onSchedule} title="Schedule a task" aria-label={`Schedule a task for ${card.title}`} className="p-1 rounded hover:bg-zinc-100 text-zinc-700 cursor-pointer"><CalendarPlus className="h-3 w-3" /></button>}
        </span>
      </div>
    </article>
  );
};
