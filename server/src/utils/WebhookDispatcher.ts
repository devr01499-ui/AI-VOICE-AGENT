/**
 * Claritiy Voice Webhook Dispatcher
 *
 * Sends call events (call_started, call_ended, call_analyzed, transcript_updated) to the agent's
 * webhook (agentConfig.webhooks) and to account-level webhooks.
 *
 * Signing (when a secret is set):
 *  - X-Claritiy-Signature / X-Signature-SHA256: HMAC-SHA256(secret, body)   [unchanged, for existing receivers]
 *  - X-Claritiy-Timestamp: unix seconds
 *  - X-Claritiy-Signature-V2: HMAC-SHA256(secret, `${timestamp}.${body}`)  [lets receivers reject replays]
 *
 * Paid plans only: nothing is sent unless the account has an active paid plan (hasActivePaidPlan).
 *
 * Delivery: SSRF-checked URL, no redirects, 8 s timeout per attempt, up to 3 attempts with backoff
 * on network errors / 5xx / 429 (never on other 4xx), all targets in parallel.
 *
 * Delivery log (U6): the result of every send for a call (call_started, call_ended, call_analyzed;
 * not the per-turn transcript_updated) is kept as a CallEvent 'webhook_delivery' so Call History can
 * show it. Only the host of the URL is kept (paths and query strings can carry tokens), never the
 * body, headers or secret.
 */

import { ssrfSafeDispatcher } from './ssrfValidator';
import crypto from 'crypto';
import { logger } from './logger';
import { prisma } from '../lib/prisma';
import { assertSafeUrl } from './ssrfValidator';
import { revealSecret } from './agentSecrets';
import { parseToolHeaders } from '../runtime/agentTools';
import { ownerHasActivePaidPlan, clearPaidPlanCacheForTests } from '../middleware/planValidation';

export type WebhookEventType = 'call_started' | 'call_ended' | 'call_analyzed' | 'transcript_updated';

export interface DispatchWebhookParams {
  agentId?: string;
  userId?: string;
  eventType: WebhookEventType;
  payload: Record<string, any>;
}

export const WEBHOOK_TIMEOUT_MS = 8_000;
/** call_analyzed carries the call transcript, capped to keep the request small. */
export const WEBHOOK_TRANSCRIPT_MAX_CHARS = 50_000;
export const WEBHOOK_MAX_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [1_000, 3_000];

/** What happened to one webhook send. */
export interface WebhookDeliveryResult {
  ok: boolean;
  httpStatus: number | null;
  attempts: number;
  durationMs: number;
  error: string | null;
}

/** Events that are listed per call in Call History (transcript_updated fires every turn: not listed). */
const LOGGED_EVENTS = new Set<string>(['call_started', 'call_ended', 'call_analyzed']);

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return 'invalid address'; }
}

async function logDeliveries(callId: string, eventType: string, rows: Array<{ target: 'agent' | 'account'; url: string; result: WebhookDeliveryResult }>): Promise<void> {
  if (!rows.length) return;
  try {
    await prisma.callEvent.createMany({
      data: rows.map((r) => ({
        callId,
        eventType: 'webhook_delivery',
        payload: JSON.stringify({
          event: eventType,
          target: r.target,
          host: hostOf(r.url),
          ok: r.result.ok,
          httpStatus: r.result.httpStatus,
          attempts: r.result.attempts,
          durationMs: r.result.durationMs,
          error: r.result.error ? r.result.error.slice(0, 200) : null,
        }),
      })),
    });
  } catch (err) {
    // The log must never affect delivery or the call (e.g. a test call id that has no row).
    logger.warn('WebhookDispatcher: delivery log not saved', { eventType, error: String(err) });
  }
}

/** Short cache of each agent's webhook settings (transcript events fire once per turn). */
const agentWebhookCache = new Map<string, { at: number; cfg: any; ownerId: string | null }>();
const CACHE_MS = 30_000;

async function agentWebhookConfig(agentId: string): Promise<{ cfg: any; ownerId: string | null }> {
  const hit = agentWebhookCache.get(agentId);
  if (hit && Date.now() - hit.at < CACHE_MS) return { cfg: hit.cfg, ownerId: hit.ownerId };
  const agent = await prisma.agent.findUnique({ where: { id: agentId }, select: { agentConfig: true, userId: true } });
  let cfg: any = null;
  if (agent?.agentConfig) {
    try {
      const parsed = typeof agent.agentConfig === 'string' ? JSON.parse(agent.agentConfig) : agent.agentConfig;
      cfg = parsed?.webhooks || null;
    } catch {
      cfg = null;
    }
  }
  const ownerId = agent?.userId || null;
  agentWebhookCache.set(agentId, { at: Date.now(), cfg, ownerId });
  return { cfg, ownerId };
}

/** Tests only. */
export function clearWebhookCacheForTests(): void {
  agentWebhookCache.clear();
  clearPaidPlanCacheForTests();
}

export class WebhookDispatcher {
  static async dispatch(params: DispatchWebhookParams): Promise<void> {
    const { agentId, userId, eventType, payload } = params;
    const deliveries: Array<Promise<void>> = [];
    const results: Array<{ target: 'agent' | 'account'; url: string; result: WebhookDeliveryResult }> = [];
    const track = (target: 'agent' | 'account', url: string, p: Promise<WebhookDeliveryResult>) =>
      deliveries.push(p.then((result) => { results.push({ target, url, result }); }));
    try {
      const agentHook = agentId ? await agentWebhookConfig(agentId) : null;
      // Webhooks are a paid-plan feature (owner decision 2026-12-15): nothing is sent for an account
      // without an active paid plan. The account is the call's owner, else the agent's owner.
      const ownerId = userId || agentHook?.ownerId || null;
      if (!ownerId || !(await ownerHasActivePaidPlan(ownerId))) {
        if (agentHook?.cfg?.url) logger.info('WebhookDispatcher: skipped, no active paid plan', { eventType, agentId });
        return;
      }

      if (agentHook) {
        const webhookCfg = agentHook.cfg;
        if (webhookCfg && typeof webhookCfg.url === 'string' && webhookCfg.url && (!Array.isArray(webhookCfg.events) || webhookCfg.events.includes(eventType))) {
          track('agent', webhookCfg.url, WebhookDispatcher.deliver(webhookCfg.url, revealSecret(webhookCfg.secret), eventType, payload, parseToolHeaders(webhookCfg.headers)));
        }
      }

      if (userId) {
        const accountWebhooks = await prisma.webhook.findMany({
          where: {
            userId,
            isActive: true,
            OR: [{ eventType: eventType }, { eventType: 'call.*' }, { eventType: '*' }],
          },
        });
        for (const wh of accountWebhooks) {
          track('account', wh.url, WebhookDispatcher.deliver(wh.url, revealSecret(wh.secretKey) || undefined, eventType, payload));
        }
      }
      await Promise.allSettled(deliveries);
      const callId = typeof payload?.callId === 'string' ? payload.callId : null;
      if (callId && LOGGED_EVENTS.has(eventType)) await logDeliveries(callId, eventType, results);
    } catch (err) {
      logger.error('WebhookDispatcher: Error dispatching webhook event', { eventType, error: String(err) });
    }
  }

  /** Delivers one webhook with retries. Resolves true when a 2xx was received. Never throws. */
  static async sendSignedWebhook(
    url: string,
    secretKey: string | undefined,
    eventType: string,
    payload: Record<string, any>,
    customHeaders?: Record<string, string>
  ): Promise<boolean> {
    return (await WebhookDispatcher.deliver(url, secretKey, eventType, payload, customHeaders)).ok;
  }

  /** Same delivery as sendSignedWebhook, with the details of what happened. Never throws. */
  static async deliver(
    url: string,
    secretKey: string | undefined,
    eventType: string,
    payload: Record<string, any>,
    customHeaders?: Record<string, string>
  ): Promise<WebhookDeliveryResult> {
    const started = Date.now();
    const done = (ok: boolean, httpStatus: number | null, attempts: number, error: string | null): WebhookDeliveryResult =>
      ({ ok, httpStatus, attempts, durationMs: Date.now() - started, error });
    try {
      // OWASP A10: SSRF Defense for user-configured webhooks
      await assertSafeUrl(url);
    } catch (err: any) {
      logger.warn('WebhookDispatcher: webhook URL refused', { eventType, error: err?.message || String(err) });
      return done(false, null, 0, 'Address refused: private or unsafe network address');
    }

    const body = JSON.stringify({ event: eventType, timestamp: new Date().toISOString(), data: payload });
    const unixTs = Math.floor(Date.now() / 1000).toString();
    const headers: Record<string, string> = {
      ...(customHeaders || {}),
      'Content-Type': 'application/json',
      'User-Agent': 'Claritiy-Voice-Webhook/1.1',
      'X-Claritiy-Event': eventType,
      'X-Claritiy-Timestamp': unixTs,
    };
    if (secretKey) {
      const signature = crypto.createHmac('sha256', secretKey).update(body).digest('hex');
      headers['X-Claritiy-Signature'] = signature;
      headers['X-Signature-SHA256'] = signature;
      headers['X-Claritiy-Signature-V2'] = crypto.createHmac('sha256', secretKey).update(`${unixTs}.${body}`).digest('hex');
    }

    let lastStatus: number | null = null;
    let lastError: string | null = null;
    let attempts = 0;
    for (let attempt = 1; attempt <= WEBHOOK_MAX_ATTEMPTS; attempt++) {
      attempts = attempt;
      let retryable = true;
      try {
        const response = await fetch(url, {
          ...({ dispatcher: ssrfSafeDispatcher } as object), // connect-time SSRF check (DNS rebinding)
          method: 'POST',
          headers,
          body,
          signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
          redirect: 'error',
        });
        lastStatus = response.status;
        if (response.ok) {
          logger.info('WebhookDispatcher: Webhook delivered', { eventType, status: response.status, attempt });
          return done(true, response.status, attempt, null);
        }
        lastError = `Answered HTTP ${response.status}`;
        retryable = response.status >= 500 || response.status === 429;
        logger.warn('WebhookDispatcher: webhook answered with an error', { eventType, status: response.status, attempt });
      } catch (err: any) {
        logger.warn('WebhookDispatcher: webhook delivery failed', { eventType, attempt, error: err?.message || String(err) });
        lastStatus = null;
        lastError = err?.name === 'TimeoutError' ? `No answer within ${WEBHOOK_TIMEOUT_MS / 1000} s` : 'Could not connect';
      }
      if (!retryable || attempt === WEBHOOK_MAX_ATTEMPTS) break;
      await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt - 1] ?? 3_000));
    }
    return done(false, lastStatus, attempts, lastError);
  }
}
