import { useEffect, useState } from 'react';
import { Bot, CheckCircle2, PhoneOff, XCircle } from 'lucide-react';
import { fetchCallDetails, type CallDetails } from '../../api';
import { formatTime, formatCompactDateTime } from '../../lib/dateFormat';

/**
 * U6 (docs/COMPETITOR_GAP_BOLNA.md 9.3): the parts of a call that explain what happened:
 *  - How it ended: who hung up and why
 *  - Webhooks: each send of call_started / call_ended / call_analyzed with its result
 *  - Agent snapshot: the prompt and settings this call ran with (saved version number)
 * Any unexpected answer (older backend during a deploy) shows nothing, never a crash.
 */

const ENDED_BY: Record<string, string> = {
  caller: 'The caller hung up',
  agent: 'The AI agent ended the call',
  provider: 'The phone network ended the call',
  system: 'Ended automatically by Claritiy',
};

const END_REASON: Record<string, string> = {
  completed: 'Call completed',
  caller_hangup: 'Caller hung up',
  agent_hangup: 'Agent said goodbye and hung up',
  no_answer: 'Nobody answered',
  busy: 'Line busy',
  rejected: 'Call declined',
  failed: 'Could not connect',
  timeout: 'Ring time ran out',
  safety_timeout: 'Maximum call length reached',
  balance_exhausted: 'Out of calling minutes',
  outside_business_hours: 'Outside calling hours',
  provider_error: 'Phone network error',
  opted_out: 'Caller asked not to be called again',
};

const EVENT_LABEL: Record<string, string> = {
  call_started: 'Call started',
  call_ended: 'Call ended',
  call_analyzed: 'Call analysed',
};

function plainCode(code: string | null | undefined): string {
  const s = String(code || '').replace(/_/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

type Tab = 'end' | 'webhooks' | 'agent';

export function CallDetailsPanel({ callId, className = '' }: { callId: string; className?: string }) {
  const [data, setData] = useState<CallDetails | null>(null);
  const [tab, setTab] = useState<Tab>('end');

  useEffect(() => {
    let alive = true;
    setData(null);
    setTab('end');
    if (!callId) return;
    fetchCallDetails(callId)
      .then((d: any) => {
        if (!alive || !d || typeof d !== 'object') return;
        setData({
          status: String(d.status || ''),
          endReason: d.endReason || null,
          endedBy: d.endedBy || null,
          endDetail: d.endDetail || null,
          webhookDeliveries: Array.isArray(d.webhookDeliveries) ? d.webhookDeliveries : [],
          agentSnapshots: Array.isArray(d.agentSnapshots) ? d.agentSnapshots : [],
        });
      })
      .catch(() => { if (alive) setData(null); });
    return () => { alive = false; };
  }, [callId]);

  if (!data) return null;

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: 'end', label: 'How it ended' },
    { id: 'webhooks', label: `Webhooks (${data.webhookDeliveries.length})` },
    { id: 'agent', label: 'Agent snapshot' },
  ];

  return (
    <div data-testid="call-details" className={`rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/60 dark:bg-slate-900/40 ${className}`}>
      <div role="tablist" aria-label="Call details" className="flex gap-1 p-1.5 border-b border-slate-200 dark:border-slate-700 overflow-x-auto">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            data-testid={`call-details-tab-${t.id}`}
            onClick={() => setTab(t.id)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${tab === t.id ? 'bg-[var(--cv-primary)] text-white' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" className="p-3 text-xs text-slate-700 dark:text-slate-200">
        {tab === 'end' && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2" data-testid="call-details-end">
            <dt className="font-semibold text-slate-500 flex items-center gap-1.5"><PhoneOff className="w-3.5 h-3.5" /> Who ended it</dt>
            <dd data-testid="call-ended-by" className="break-words">{data.endedBy ? (ENDED_BY[data.endedBy] || plainCode(data.endedBy)) : 'Not recorded for this call'}</dd>
            <dt className="font-semibold text-slate-500">Reason</dt>
            <dd data-testid="call-end-reason" className="break-words">{data.endReason ? (END_REASON[data.endReason] || plainCode(data.endReason)) : 'Not recorded for this call'}</dd>
            {data.endDetail && data.endDetail !== data.endReason && (
              <>
                <dt className="font-semibold text-slate-500">Detail</dt>
                <dd className="break-words text-slate-500">{data.endDetail}</dd>
              </>
            )}
          </dl>
        )}

        {tab === 'webhooks' && (
          data.webhookDeliveries.length === 0 ? (
            <p className="text-slate-500" data-testid="call-webhooks-empty">
              No webhook was sent for this call. Webhooks are set in the agent's Webhook Settings (paid plans). Calls made before this record was added have none.
            </p>
          ) : (
            <ul className="space-y-1.5" data-testid="call-webhooks">
              {data.webhookDeliveries.map((w, i) => (
                <li key={i} className="flex items-start gap-2 min-w-0 p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                  {w.ok ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 mt-0.5 flex-shrink-0" /> : <XCircle className="w-3.5 h-3.5 text-red-500 mt-0.5 flex-shrink-0" />}
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold break-words">
                      {EVENT_LABEL[w.event] || plainCode(w.event)} <span className="font-normal text-slate-500">to {w.host || 'your address'}{w.target === 'account' ? ' (account webhook)' : ''}</span>
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {w.ok ? `Delivered${w.httpStatus ? ` · HTTP ${w.httpStatus}` : ''}` : `Not delivered · ${w.error || (w.httpStatus ? `HTTP ${w.httpStatus}` : 'no answer')}`}
                      {` · ${w.attempts} ${w.attempts === 1 ? 'try' : 'tries'}`}
                      {typeof w.durationMs === 'number' ? ` · ${(w.durationMs / 1000).toFixed(1)} s` : ''}
                      {` · ${formatTime(w.at, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )
        )}

        {tab === 'agent' && (
          data.agentSnapshots.length === 0 ? (
            <p className="text-slate-500" data-testid="call-snapshot-empty">
              No snapshot for this call. Snapshots are kept for calls made since this record was added.
            </p>
          ) : (
            <div className="space-y-3" data-testid="call-snapshots">
              {data.agentSnapshots.map((s, i) => (
                <div key={i} className="space-y-2" data-testid="call-snapshot">
                  <div className="flex flex-wrap items-center gap-2">
                    <Bot className="w-4 h-4 text-[var(--cv-primary)]" />
                    <span className="font-bold">{s.agentName}</span>
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 font-semibold" data-testid="call-snapshot-version">Version {s.version}</span>
                    {s.handoff && <span className="text-slate-500">(took over during the call)</span>}
                    <span className="text-slate-500">saved {formatCompactDateTime(s.savedAt)}</span>
                  </div>
                  {s.editedSince && (
                    <p className="text-[11px] text-amber-700 dark:text-amber-400" data-testid="call-snapshot-edited">
                      This agent has been saved again since this call. What you see here is what the call used.
                    </p>
                  )}
                  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                    {s.settings.voice && (<><dt className="font-semibold text-slate-500">Voice</dt><dd>{s.settings.voice}</dd></>)}
                    {s.settings.languageMode && (<><dt className="font-semibold text-slate-500">Language</dt><dd>{s.settings.languageMode === 'auto' ? 'Automatic' : s.settings.languageMode}</dd></>)}
                    {s.settings.model && (<><dt className="font-semibold text-slate-500">Model</dt><dd className="break-all">{s.settings.model}</dd></>)}
                    {typeof s.settings.temperature === 'number' && (<><dt className="font-semibold text-slate-500">Creativity</dt><dd>{s.settings.temperature}</dd></>)}
                    <dt className="font-semibold text-slate-500">Functions</dt><dd className="break-words">{s.settings.functions && s.settings.functions.length ? s.settings.functions.join(', ') : 'None'}</dd>
                    <dt className="font-semibold text-slate-500">Knowledge base</dt><dd>{s.settings.knowledgeBaseDocs ? `${s.settings.knowledgeBaseDocs} document${s.settings.knowledgeBaseDocs === 1 ? '' : 's'}` : 'None'}</dd>
                    {typeof s.settings.flowSteps === 'number' && (<><dt className="font-semibold text-slate-500">Flow steps</dt><dd>{s.settings.flowSteps}</dd></>)}
                  </dl>
                  {s.settings.firstMessage && (
                    <div>
                      <p className="font-semibold text-slate-500 mb-1">Opening line</p>
                      <p className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 whitespace-pre-wrap break-words">{s.settings.firstMessage}</p>
                    </div>
                  )}
                  <div>
                    <p className="font-semibold text-slate-500 mb-1">Prompt</p>
                    <pre data-testid="call-snapshot-prompt" className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 whitespace-pre-wrap break-words max-h-56 overflow-y-auto font-sans text-xs">{s.settings.systemPrompt || '(empty)'}</pre>
                  </div>
                </div>
              ))}
            </div>
          )
        )}
      </div>
    </div>
  );
}
