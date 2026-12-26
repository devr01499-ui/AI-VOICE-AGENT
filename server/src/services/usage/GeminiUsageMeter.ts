/**
 * Records Gemini usage (tokens) per account and per feature, for the admin console.
 *
 * - record() never throws and never waits on the database: events are buffered and written in
 *   batches (every 5 s, or at 200 events), so metering can never slow a call or a request down.
 * - Live voice sessions report usage on many messages; LiveUsageTally keeps the last figure of each
 *   turn (the turnComplete message carries the final count) and sums the turns.
 */
import { prisma } from '../../lib/prisma';
import { logger } from '../../utils/logger';

/** Which feature used Gemini. Shown in the admin console. */
export type GeminiUsageSource =
  | 'voice_call'
  | 'browser_test'
  | 'call_report'
  | 'prompt_coach'
  | 'test_lab'
  | 'agent_builder'
  | 'kb_indexing'
  | 'kb_search'
  | 'website_chat_text'
  | 'website_chat_voice'
  | 'flow_assistant'
  | 'other';

export const USAGE_SOURCES: readonly GeminiUsageSource[] = [
  'voice_call', 'browser_test', 'call_report', 'prompt_coach', 'test_lab', 'agent_builder',
  'kb_indexing', 'kb_search', 'website_chat_text', 'website_chat_voice', 'flow_assistant', 'other',
];

export type KeyOwner = 'platform' | 'customer';

export interface GeminiUsageInput {
  userId: string | null;
  source: GeminiUsageSource;
  model: string;
  keyOwner: KeyOwner;
  inputTokens?: number;
  outputTokens?: number;
  audioInputTokens?: number;
  audioOutputTokens?: number;
  requests?: number;
  estimated?: boolean;
  refId?: string | null;
}

/** Google's usageMetadata (text API and Live API share these field names). */
export interface GoogleUsageMetadata {
  promptTokenCount?: number;
  responseTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  toolUsePromptTokenCount?: number;
  totalTokenCount?: number;
  promptTokensDetails?: Array<{ modality?: string; tokenCount?: number }>;
  responseTokensDetails?: Array<{ modality?: string; tokenCount?: number }>;
  candidatesTokensDetails?: Array<{ modality?: string; tokenCount?: number }>;
}

const FLUSH_INTERVAL_MS = 5_000;
const FLUSH_AT = 200;
/** Never hold more than this in memory if the database is down (oldest are dropped, with a log line). */
const MAX_BUFFER = 5_000;

const n = (v: unknown): number => {
  const x = Math.round(Number(v));
  return Number.isFinite(x) && x > 0 ? Math.min(x, 2_000_000_000) : 0;
};

function audioOf(details: GoogleUsageMetadata['promptTokensDetails']): number {
  if (!Array.isArray(details)) return 0;
  return details.reduce((sum, d) => sum + (String(d?.modality || '').toUpperCase() === 'AUDIO' ? n(d?.tokenCount) : 0), 0);
}

/** Google's usage block → our token fields. Thinking tokens are billed as output, so they are added there. */
export function tokensFromGoogleUsage(meta: GoogleUsageMetadata | null | undefined) {
  if (!meta || typeof meta !== 'object') return null;
  const inputTokens = n(meta.promptTokenCount) + n(meta.toolUsePromptTokenCount);
  const outputTokens = n(meta.responseTokenCount ?? meta.candidatesTokenCount) + n(meta.thoughtsTokenCount);
  return {
    inputTokens,
    outputTokens,
    audioInputTokens: audioOf(meta.promptTokensDetails),
    audioOutputTokens: audioOf(meta.responseTokensDetails ?? meta.candidatesTokensDetails),
  };
}

/** Embeddings return no token count: about 4 characters per token. */
export function estimateTokensFromText(chars: number): number {
  return Math.max(1, Math.ceil(n(chars) / 4));
}

type Row = {
  userId: string | null;
  source: string;
  model: string;
  keyOwner: string;
  inputTokens: number;
  outputTokens: number;
  audioInputTokens: number;
  audioOutputTokens: number;
  totalTokens: number;
  requests: number;
  estimated: boolean;
  refId: string | null;
  createdAt: Date;
};

let buffer: Row[] = [];
let timer: NodeJS.Timeout | null = null;
let flushing: Promise<void> | null = null;
let droppedSinceLastLog = 0;

function schedule(): void {
  if (timer) return;
  timer = setTimeout(() => { timer = null; void GeminiUsageMeter.flush(); }, FLUSH_INTERVAL_MS);
  timer.unref?.();
}

export const GeminiUsageMeter = {
  record(input: GeminiUsageInput): void {
    try {
      const row: Row = {
        userId: input.userId ? String(input.userId).slice(0, 64) : null,
        source: USAGE_SOURCES.includes(input.source) ? input.source : 'other',
        model: String(input.model || 'unknown').slice(0, 120),
        keyOwner: input.keyOwner === 'customer' ? 'customer' : 'platform',
        inputTokens: n(input.inputTokens),
        outputTokens: n(input.outputTokens),
        audioInputTokens: n(input.audioInputTokens),
        audioOutputTokens: n(input.audioOutputTokens),
        totalTokens: 0,
        requests: Math.max(1, n(input.requests) || 1),
        estimated: Boolean(input.estimated),
        refId: input.refId ? String(input.refId).slice(0, 120) : null,
        createdAt: new Date(),
      };
      row.totalTokens = row.inputTokens + row.outputTokens;
      buffer.push(row);
      if (buffer.length > MAX_BUFFER) {
        droppedSinceLastLog += buffer.length - MAX_BUFFER;
        buffer = buffer.slice(-MAX_BUFFER);
      }
      if (buffer.length >= FLUSH_AT) void GeminiUsageMeter.flush();
      else schedule();
    } catch (err) {
      logger.warn('[GEMINI_USAGE] could not record usage', { error: String(err) });
    }
  },

  /** Writes everything buffered. Safe to call any time (also at shutdown); never throws. */
  async flush(): Promise<void> {
    if (flushing) await flushing;
    if (!buffer.length) return;
    const batch = buffer;
    buffer = [];
    flushing = (async () => {
      try {
        await prisma.geminiUsageEvent.createMany({ data: batch });
      } catch (err: any) {
        // Put the batch back (bounded) and try again later; usage must not be lost to one DB blip.
        buffer = [...batch, ...buffer].slice(-MAX_BUFFER);
        logger.warn('[GEMINI_USAGE] could not save usage, will retry', { rows: batch.length, error: String(err?.message || err).slice(0, 160) });
        schedule();
      } finally {
        if (droppedSinceLastLog) {
          logger.error('[GEMINI_USAGE] usage buffer full: oldest records dropped', { dropped: droppedSinceLastLog });
          droppedSinceLastLog = 0;
        }
      }
    })();
    try { await flushing; } finally { flushing = null; }
  },

  /** Tests only. */
  pendingForTests(): number {
    return buffer.length;
  },
};

/**
 * Live (voice) session usage. Google attaches usageMetadata to many messages within a turn; the
 * last one of a turn (on turnComplete) is that turn's final count. Turns are summed.
 */
export class LiveUsageTally {
  private turn: ReturnType<typeof tokensFromGoogleUsage> = null;
  private total = { inputTokens: 0, outputTokens: 0, audioInputTokens: 0, audioOutputTokens: 0, turns: 0 };

  observe(meta: GoogleUsageMetadata | null | undefined): void {
    const t = tokensFromGoogleUsage(meta);
    if (t) this.turn = t;
  }

  endTurn(): void {
    if (!this.turn) return;
    this.total.inputTokens += this.turn.inputTokens;
    this.total.outputTokens += this.turn.outputTokens;
    this.total.audioInputTokens += this.turn.audioInputTokens;
    this.total.audioOutputTokens += this.turn.audioOutputTokens;
    this.total.turns += 1;
    this.turn = null;
  }

  /** Closes the open turn and returns (then zeroes) everything counted so far. */
  drain() {
    this.endTurn();
    const out = { ...this.total };
    this.total = { inputTokens: 0, outputTokens: 0, audioInputTokens: 0, audioOutputTokens: 0, turns: 0 };
    return out;
  }
}

/** Records a drained Live tally (skips empty sessions). */
export function recordLiveUsage(tally: LiveUsageTally | undefined, base: Omit<GeminiUsageInput, 'inputTokens' | 'outputTokens' | 'audioInputTokens' | 'audioOutputTokens' | 'requests'>): void {
  if (!tally) return;
  const t = tally.drain();
  if (!t.inputTokens && !t.outputTokens) return;
  GeminiUsageMeter.record({ ...base, ...t, requests: Math.max(1, t.turns) });
}
