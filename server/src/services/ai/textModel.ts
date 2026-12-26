/**
 * Shared client for one-shot text generation (Prompt Coach, Test Lab).
 *
 * - Timeouts on every request, one retry for temporary failures, then the next model in the list.
 * - The workspace's own Gemini key (bring-your-own-key) is used when saved; otherwise the platform key.
 * - The transport is swappable so tests run the real code path without calling the live API.
 *
 * Never log prompts or keys from here; log only model names, durations and error kinds.
 */
import { GoogleGenerativeAI } from '@google/generative-ai';
import { textModelCandidates as geminiTextModelCandidates } from '../../config/geminiModels';
import { prisma } from '../../lib/prisma';
import { logger } from '../../utils/logger';
import { EncryptionService } from '../../utils/EncryptionService';
import { GeminiUsageMeter, GeminiUsageSource, GoogleUsageMetadata, tokensFromGoogleUsage } from '../usage/GeminiUsageMeter';

export interface TextGenerationRequest {
  model: string;
  apiKey: string;
  systemInstruction: string;
  prompt: string;
  temperature: number;
  maxOutputTokens: number;
  /** Ask the model for a JSON object. */
  json: boolean;
  timeoutMs: number;
  /** Earlier turns of a conversation (oldest first); `prompt` is the newest user turn. */
  history?: ChatTurn[];
  /** How long the model may think before answering (less = faster first word). Omitted = model default. */
  thinking?: ThinkingLevel;
  /** Streaming: called with each new piece of text as the model writes it. */
  onDelta?: (text: string) => void;
}

export type ThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

export interface ChatTurn {
  role: 'user' | 'model';
  text: string;
}

/** A transport returns the text, or the text plus Google's usage block (tests may return a bare string). */
export type TextGenerationResult = string | { text: string; usage?: GoogleUsageMetadata | null };

export interface TextModelTransport {
  generate(request: TextGenerationRequest): Promise<TextGenerationResult>;
}

/** Error kinds the routes turn into clear HTTP answers. */
export type TextModelErrorKind = 'not_configured' | 'timeout' | 'rate_limited' | 'unavailable' | 'blocked' | 'bad_output';

export class TextModelError extends Error {
  constructor(public readonly kind: TextModelErrorKind, message: string) {
    super(message);
    this.name = 'TextModelError';
  }
}

const geminiTransport: TextModelTransport = {
  async generate(req) {
    const client = new GoogleGenerativeAI(req.apiKey);
    const model = client.getGenerativeModel(
      {
        model: req.model,
        systemInstruction: req.systemInstruction,
        generationConfig: {
          temperature: req.temperature,
          maxOutputTokens: req.maxOutputTokens,
          ...(req.json ? { responseMimeType: 'application/json' } : {}),
          ...(req.thinking ? { thinkingConfig: { thinkingLevel: req.thinking } } : {}),
        } as any,
      },
      { timeout: req.timeoutMs },
    );
    const request = req.history && req.history.length
      ? {
          contents: [
            ...req.history.map((t) => ({ role: t.role, parts: [{ text: t.text }] })),
            { role: 'user', parts: [{ text: req.prompt }] },
          ],
        }
      : { contents: [{ role: 'user', parts: [{ text: req.prompt }] }] };
    if (req.onDelta) {
      const streamed = await model.generateContentStream(request);
      let text = '';
      for await (const chunk of streamed.stream) {
        let piece = '';
        try { piece = chunk.text(); } catch { piece = ''; }
        if (piece) {
          text += piece;
          req.onDelta(piece);
        }
      }
      const final = await streamed.response;
      const blocked = final.promptFeedback?.blockReason;
      if (blocked && !text) throw new TextModelError('blocked', `Request blocked by the model safety filter (${blocked}).`);
      return { text, usage: (final as any).usageMetadata ?? null };
    }
    const result = await model.generateContent(request);
    const blockReason = result.response.promptFeedback?.blockReason;
    if (blockReason) throw new TextModelError('blocked', `Request blocked by the model safety filter (${blockReason}).`);
    return { text: result.response.text(), usage: (result.response as any).usageMetadata ?? null };
  },
};

let activeTransport: TextModelTransport = geminiTransport;

/** Tests only: replace the network transport. Pass null to restore the real one. */
export function setTextModelTransportForTests(transport: TextModelTransport | null): void {
  activeTransport = transport ?? geminiTransport;
}

/** Ordered model list: configured builder model first (unless Google removed it), then a stable fallback. */
export function textModelCandidates(): string[] {
  return geminiTextModelCandidates(process.env.GEMINI_BUILDER_MODEL);
}

/** The workspace's own Gemini key if saved, else the platform key, else null. */
export async function resolveTextModelApiKey(workspaceId: string): Promise<string | null> {
  return (await resolveKeyWithOwner(workspaceId))?.key ?? null;
}

async function resolveKeyWithOwner(workspaceId: string): Promise<{ key: string; owner: 'platform' | 'customer' } | null> {
  try {
    const owner = await prisma.user.findUnique({ where: { id: workspaceId }, select: { geminiApiKey: true } });
    const own = EncryptionService.decryptIfEncrypted(owner?.geminiApiKey);
    if (own && own.trim()) return { key: own.trim(), owner: 'customer' };
  } catch (e) {
    logger.warn('textModel: could not read workspace API key, using platform key', { error: String(e) });
  }
  const platform = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY || process.env.GOOGLE_API_KEY;
  return platform && platform.trim() ? { key: platform.trim(), owner: 'platform' } : null;
}

/** Feature label for the usage records (admin console). */
export function usageSourceForPurpose(purpose: string): GeminiUsageSource {
  const p = String(purpose || '').toLowerCase();
  if (p === 'call_report') return 'call_report';
  if (p === 'prompt-coach') return 'prompt_coach';
  if (p === 'flow-assistant') return 'flow_assistant';
  if (p.startsWith('test-lab')) return 'test_lab';
  if (p === 'agent-builder' || p === 'agent-chat' || p === 'test-llm') return 'agent_builder';
  return 'other';
}

function classify(err: unknown): TextModelErrorKind {
  if (err instanceof TextModelError) return err.kind;
  const msg = String((err as any)?.message || err).toLowerCase();
  const status = Number((err as any)?.status || (err as any)?.statusCode || 0);
  if (msg.includes('timeout') || msg.includes('timed out') || msg.includes('aborted') || (err as any)?.name === 'AbortError') return 'timeout';
  if (status === 429 || msg.includes('429') || msg.includes('quota') || msg.includes('rate limit') || msg.includes('resource_exhausted')) return 'rate_limited';
  if (msg.includes('safety') || msg.includes('blocked')) return 'blocked';
  return 'unavailable';
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TextModelError('timeout', `Model did not answer within ${ms} ms.`)), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

export interface GenerateTextOptions {
  workspaceId: string;
  systemInstruction: string;
  prompt: string;
  temperature?: number;
  maxOutputTokens?: number;
  json?: boolean;
  /** Per attempt. */
  timeoutMs?: number;
  /** Label for logs, e.g. "prompt-coach". */
  purpose: string;
  /** Earlier conversation turns, for chat-style features. */
  history?: ChatTurn[];
  /** Models to try in order (default: the builder model list). */
  models?: string[];
  /**
   * Platform features with no customer account (website chatbot): this key is used instead of the
   * workspace lookup, and usage is recorded with no account (userId null).
   */
  platformApiKey?: string;
  /** Usage label; derived from `purpose` when not given. */
  usageSource?: GeminiUsageSource;
  /** Call id or conversation id stored with the usage record. */
  usageRefId?: string;
  /** Shorter thinking = faster answers. Dropped automatically if a model refuses the setting. */
  thinking?: ThinkingLevel;
  /** Streaming: each new piece of text. A stream that already sent text is never retried (no duplicates). */
  onDelta?: (text: string) => void;
}

/** Turns from the browser into a valid conversation: known roles, text only, size-capped, starting with the user. */
export function sanitizeChatHistory(raw: unknown, maxTurns = 40, maxChars = 4000): ChatTurn[] {
  if (!Array.isArray(raw)) return [];
  const turns: ChatTurn[] = [];
  for (const m of raw.slice(-maxTurns)) {
    const text = String((m as any)?.text ?? (m as any)?.content ?? '').slice(0, maxChars).trim();
    if (!text) continue;
    const role: ChatTurn['role'] = (m as any)?.role === 'user' ? 'user' : 'model';
    // Consecutive turns of the same speaker are merged (the model expects alternating turns).
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.text += `\n${text}`;
    else turns.push({ role, text });
  }
  // A conversation must open with the user; an agent that greets first keeps its greeting.
  if (turns.length && turns[0].role === 'model') turns.unshift({ role: 'user', text: '(call connected)' });
  // The new message is the next user turn, so an unanswered user turn is folded into the agent's silence.
  if (turns.length && turns[turns.length - 1].role === 'user') turns.push({ role: 'model', text: '(no reply)' });
  return turns;
}

/**
 * Generates text. Tries each candidate model; a temporary failure (timeout, rate limit, outage)
 * is retried once on the same model before moving on. Safety blocks are not retried.
 */
export async function generateText(opts: GenerateTextOptions): Promise<{ text: string; model: string }> {
  const resolved = opts.platformApiKey && opts.platformApiKey.trim()
    ? { key: opts.platformApiKey.trim(), owner: 'platform' as const }
    : opts.platformApiKey !== undefined ? null : await resolveKeyWithOwner(opts.workspaceId);
  if (!resolved) throw new TextModelError('not_configured', 'No AI model key is configured.');
  const apiKey = resolved.key;

  let lastKind: TextModelErrorKind = 'unavailable';
  let thinking = opts.thinking;
  let streamed = false;
  const onDelta = opts.onDelta ? (t: string) => { streamed = true; opts.onDelta!(t); } : undefined;
  for (const model of (opts.models && opts.models.length ? opts.models : textModelCandidates())) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const started = Date.now();
      const timeoutMs = opts.timeoutMs ?? 25_000;
      try {
        const out = await withTimeout(
          activeTransport.generate({
            model,
            apiKey,
            systemInstruction: opts.systemInstruction,
            prompt: opts.prompt,
            temperature: opts.temperature ?? 0.3,
            maxOutputTokens: opts.maxOutputTokens ?? 4096,
            json: opts.json ?? false,
            timeoutMs,
            ...(opts.history && opts.history.length ? { history: opts.history } : {}),
            ...(thinking ? { thinking } : {}),
            ...(onDelta ? { onDelta } : {}),
          }),
          timeoutMs + 1_000,
        );
        logger.info('textModel: generated', { purpose: opts.purpose, model, attempt, ms: Date.now() - started });
        const text = typeof out === 'string' ? out : out?.text;
        const tokens = typeof out === 'string' ? null : tokensFromGoogleUsage(out?.usage);
        GeminiUsageMeter.record({
          userId: opts.platformApiKey !== undefined ? null : opts.workspaceId || null,
          source: opts.usageSource ?? usageSourceForPurpose(opts.purpose),
          model,
          keyOwner: resolved.owner,
          ...(tokens ?? { inputTokens: Math.ceil((opts.systemInstruction.length + opts.prompt.length) / 4), outputTokens: Math.ceil(String(text ?? '').length / 4) }),
          estimated: !tokens,
          refId: opts.usageRefId ?? null,
        });
        return { text: String(text ?? ''), model };
      } catch (err) {
        lastKind = classify(err);
        logger.warn('textModel: attempt failed', { purpose: opts.purpose, model, attempt, kind: lastKind, ms: Date.now() - started });
        if (lastKind === 'blocked') throw new TextModelError('blocked', 'The AI model declined this request.');
        // Part of the answer already reached the visitor: a retry would repeat it.
        if (streamed) throw new TextModelError(lastKind, 'The AI model stopped mid-answer.');
        // A model that does not accept the thinking setting: same model again without it.
        if (thinking && /thinking/i.test(String((err as any)?.message || err))) {
          logger.warn('textModel: model refused the thinking setting; retrying without it', { purpose: opts.purpose, model });
          thinking = undefined;
          attempt--;
          continue;
        }
        if (attempt === 1) await new Promise((r) => setTimeout(r, 400));
      }
    }
  }
  throw new TextModelError(lastKind, 'The AI model is temporarily unavailable.');
}
