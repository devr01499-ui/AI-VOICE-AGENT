import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Lock, Send, Sparkles, Undo2, X } from 'lucide-react';
import type { AssistantEstimate, AssistantUsage, FlowAssistantMessage, FlowAssistantResult } from '../../api';
import { goTo } from '../../lib/systemDialog';

type ChatEntry = FlowAssistantMessage & { changes?: string[]; notes?: string[]; issues?: string[]; error?: boolean; tookMs?: number };

/** Used before the server has measured real answers: a fixed start plus time per step (the answer repeats the flow). */
const DEFAULT_ESTIMATE: AssistantEstimate = { baseMs: 4000, perStepMs: 500, measured: false };
const LIMIT_REACHED = (limit: number) => `You have used today's ${limit} assistant messages. They come back at midnight (India time). You can still change the flow by hand.`;

const seconds = (ms: number) => Math.max(1, Math.round(ms / 1000));

/**
 * Shown while the assistant works: moving dots, a bar that fills towards the estimate, the seconds
 * passed and the usual time. The bar never reaches the end before the answer arrives.
 */
function WorkingIndicator({ startedAt, estimateMs, measured }: { startedAt: number; estimateMs: number; measured: boolean }) {
  // Counted from when the message was sent, so closing and reopening the panel keeps the right time.
  const [elapsed, setElapsed] = useState(() => Date.now() - startedAt);
  useEffect(() => {
    setElapsed(Date.now() - startedAt);
    const timer = window.setInterval(() => setElapsed(Date.now() - startedAt), 250);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  const share = elapsed / Math.max(1, estimateMs);
  // 0 → 85 % over the estimate, then slowly on towards 95 %.
  const width = share <= 1 ? share * 85 : 85 + 10 * (1 - Math.exp(-(share - 1)));
  const stage = share < 0.25 ? 'Reading your flow and knowledge base' : share < 0.8 ? 'Writing the changes' : 'Checking the changes';
  const slow = share > 1.5;
  return (
    <div className="flex justify-start" data-testid="flow-assistant-thinking">
      <div className="w-[90%] rounded-xl px-3 py-2.5 bg-slate-100 dark:bg-slate-800 text-sm text-slate-700 dark:text-slate-200">
        <div className="flex items-center gap-2" role="status" aria-live="polite">
          <span className="flex items-end gap-1 h-3" aria-hidden="true">
            {[0, 150, 300].map((d) => (
              <span key={d} className="w-1.5 h-1.5 rounded-full bg-indigo-500 motion-safe:animate-bounce" style={{ animationDelay: `${d}ms` }} />
            ))}
          </span>
          <span className="font-semibold">Working on it</span>
          <span className="sr-only">. Usually about {seconds(estimateMs)} seconds.</span>
        </div>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400" aria-hidden="true" data-testid="flow-assistant-stage">{stage}…</p>
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700" aria-hidden="true">
          <div className="h-full rounded-full bg-indigo-500 transition-[width] duration-300 ease-linear motion-safe:animate-pulse" style={{ width: `${width.toFixed(1)}%` }} data-testid="flow-assistant-progress" />
        </div>
        <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400" aria-hidden="true" data-testid="flow-assistant-eta">
          {seconds(elapsed)} s · usually about {seconds(estimateMs)} s{measured ? '' : ' (estimate)'}
        </p>
        {slow && (
          <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300" data-testid="flow-assistant-slow">Taking longer than usual. Big flows take more time. You can keep editing; the answer will not overwrite your edits.</p>
        )}
      </div>
    </div>
  );
}

const SUGGESTIONS = [
  'Ask for the caller\'s budget and preferred location before booking',
  'When the caller asks for a person, transfer them to our team',
  'After the call, send our brochure on WhatsApp if they were interested',
];

/**
 * The flow builder's AI assistant (Enterprise): the business writes what it wants in plain words and
 * the assistant changes the call flow or the follow-ups on the canvas. It only proposes: every change
 * shows on the canvas, can be undone, and nothing is saved until the business presses Save.
 */
export default function FlowAssistantPanel({ open, onClose, allowed, blockedReason, onAsk, undoCount, onUndo, usage: usageIn = null, estimate: estimateIn = null, steps = 0 }: {
  open: boolean;
  onClose: () => void;
  /** The account's plan includes the assistant (Enterprise). */
  allowed: boolean;
  /** Why a message cannot be sent right now (for example the follow-ups are still loading). */
  blockedReason: string | null;
  onAsk: (message: string, history: FlowAssistantMessage[]) => Promise<FlowAssistantResult>;
  undoCount: number;
  onUndo: () => void;
  /** Today's messages, as the server counted them when the builder opened (null: not known yet). */
  usage?: AssistantUsage | null;
  estimate?: AssistantEstimate | null;
  /** Steps in the call flow and the follow-ups now (the answer takes longer for a bigger flow). */
  steps?: number;
}) {
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [busySince, setBusySince] = useState(0);
  // The estimate for the message being answered (fixed when it was sent, even if the flow changes meanwhile).
  const [busyEstimateMs, setBusyEstimateMs] = useState(0);
  const [usage, setUsage] = useState<AssistantUsage | null>(usageIn);
  const [estimate, setEstimate] = useState<AssistantEstimate>(estimateIn || DEFAULT_ESTIMATE);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => { if (usageIn) setUsage((u) => (u && u.used > usageIn.used ? u : usageIn)); }, [usageIn]);
  useEffect(() => { if (estimateIn) setEstimate(estimateIn); }, [estimateIn]);

  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight }); }, [entries, busy]);

  if (!open) return null;

  const limitReached = Boolean(usage && usage.limit !== null && usage.used >= usage.limit);
  const left = usage && usage.limit !== null ? Math.max(0, usage.limit - usage.used) : null;
  const sendBlocked = blockedReason || (limitReached && usage?.limit != null ? LIMIT_REACHED(usage.limit) : null);
  const estimateMs = estimate.baseMs + estimate.perStepMs * Math.min(Math.max(0, steps), 120);

  const send = async (raw: string) => {
    const message = raw.trim();
    if (!message || busy || sendBlocked) return;
    const history: FlowAssistantMessage[] = entries.filter((e) => !e.error).map((e) => ({ role: e.role, text: e.text })).slice(-6);
    setEntries((list) => [...list, { role: 'user', text: message }]);
    setText('');
    setBusySince(Date.now());
    setBusyEstimateMs(estimateMs);
    setBusy(true);
    try {
      const r = await onAsk(message, history);
      setEntries((list) => [...list, { role: 'assistant', text: r.reply, changes: r.changes, notes: r.notes, issues: r.followUps?.issues, tookMs: r.usage?.tookMs }]);
      if (r.usage) setUsage({ used: r.usage.used, limit: r.usage.limit });
      if (r.estimate) setEstimate(r.estimate);
    } catch (err: any) {
      if (err?.code === 'ASSISTANT_DAILY_LIMIT') setUsage((u) => (u && u.limit !== null ? { ...u, used: u.limit } : u));
      const textOut = (err?.status === 429 && err?.detail) || err?.message || 'The assistant could not answer. Try again.';
      setEntries((list) => [...list, { role: 'assistant', text: textOut, error: true }]);
    } finally { setBusy(false); }
  };

  return (
    <aside data-testid="flow-assistant" aria-label="AI assistant" className="absolute inset-y-0 right-0 z-40 w-full sm:w-[380px] border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl flex flex-col">
      <div className="flex items-center justify-between gap-2 px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">
        <p className="flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100"><Sparkles className="w-4 h-4 text-indigo-600" />AI assistant</p>
        <div className="flex items-center gap-1">
          {allowed && (
            <button type="button" data-testid="flow-assistant-undo" disabled={!undoCount || busy} onClick={onUndo} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40" title="Undo the last change of the assistant">
              <Undo2 className="w-3.5 h-3.5" />Undo{undoCount ? ` (${undoCount})` : ''}
            </button>
          )}
          <button type="button" aria-label="Close the assistant" onClick={onClose} className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"><X className="w-4 h-4" /></button>
        </div>
      </div>

      {!allowed ? (
        <div data-testid="flow-assistant-upsell" className="p-4 space-y-3">
          <p className="text-xs font-semibold text-indigo-600 flex items-center gap-1"><Lock className="w-3 h-3" />Enterprise plan</p>
          <p className="text-sm text-slate-600 dark:text-slate-300">Tell the assistant what you want in plain words, such as “ask for the budget before booking” or “after the call, send the brochure on WhatsApp”, and it builds it in the call flow and the follow-ups. It reads this agent's knowledge base so it uses your real products and policies.</p>
          <button type="button" className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700" onClick={() => goTo({ href: '/dashboard/billing', newTab: true })}>See the Enterprise plan</button>
        </div>
      ) : (
        <>
          <div ref={listRef} className="flex-1 overflow-y-auto p-3 space-y-3" data-testid="flow-assistant-messages">
            {entries.length === 0 && (
              <div className="space-y-2">
                <p className="text-xs text-slate-500">Write what you want to change, one change at a time. The assistant uses this agent's knowledge base. Changes appear on the canvas with a green outline; nothing is saved until you press Save.</p>
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" onClick={() => setText(s)} className="block w-full text-left rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs text-slate-700 dark:text-slate-200 hover:border-indigo-400 break-words">{s}</button>
                ))}
              </div>
            )}
            {entries.map((e, i) => (
              <div key={i} className={e.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
                <div data-testid={e.role === 'user' ? 'flow-assistant-user' : 'flow-assistant-reply'} className={`max-w-[90%] min-w-0 rounded-xl px-3 py-2 text-sm break-words whitespace-pre-wrap ${e.role === 'user' ? 'bg-indigo-600 text-white' : e.error ? 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300' : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100'}`}>
                  {e.text}
                  {e.changes && e.changes.length > 0 && (
                    <ul className="mt-2 space-y-1" data-testid="flow-assistant-changes">
                      {e.changes.map((c, k) => <li key={k} className="flex gap-1.5 text-xs text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" /><span className="min-w-0">{c}</span></li>)}
                    </ul>
                  )}
                  {[...(e.notes || []), ...(e.issues || [])].length > 0 && (
                    <ul className="mt-2 space-y-1">
                      {[...(e.notes || []), ...(e.issues || [])].map((n, k) => <li key={k} className="flex gap-1.5 text-xs text-amber-700 dark:text-amber-300"><AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" /><span className="min-w-0">{n}</span></li>)}
                    </ul>
                  )}
                  {typeof e.tookMs === 'number' && <p className="mt-1.5 text-[11px] text-slate-400" data-testid="flow-assistant-took">Took {seconds(e.tookMs)} s</p>}
                </div>
              </div>
            ))}
            {busy && <WorkingIndicator startedAt={busySince} estimateMs={busyEstimateMs} measured={estimate.measured} />}
          </div>
          <form className="border-t border-slate-200 dark:border-slate-800 p-2.5 space-y-1.5" onSubmit={(ev) => { ev.preventDefault(); void send(text); }}>
            {sendBlocked && <p className="text-xs text-amber-700 dark:text-amber-300" data-testid="flow-assistant-blocked">{sendBlocked}</p>}
            <div className="flex items-end gap-2">
              <textarea
                data-testid="flow-assistant-input"
                aria-label="Message to the assistant"
                value={text}
                maxLength={2000}
                rows={2}
                onChange={(ev) => setText(ev.target.value)}
                onKeyDown={(ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); void send(text); } }}
                placeholder="For example: if the caller is not interested, thank them and end the call"
                className="min-w-0 flex-1 resize-none rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
              />
              <button type="submit" data-testid="flow-assistant-send" aria-label="Send" disabled={busy || !text.trim() || Boolean(sendBlocked)} className="shrink-0 rounded-lg bg-indigo-600 p-2.5 text-white hover:bg-indigo-700 disabled:opacity-50"><Send className="w-4 h-4" /></button>
            </div>
            {left !== null && (
              <p className={`text-[11px] ${left <= 5 ? 'text-amber-700 dark:text-amber-300' : 'text-slate-500 dark:text-slate-400'}`} data-testid="flow-assistant-left">
                {left} of {usage!.limit} messages left today · each message counts
              </p>
            )}
          </form>
        </>
      )}
    </aside>
  );
}
