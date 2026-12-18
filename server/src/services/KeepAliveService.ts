/**
 * Keep the backend awake on Render's free plan (owner request 2026-12-18).
 *
 * Render's free web services spin down after "15 minutes without receiving any inbound traffic"
 * and take "about one minute" to wake (render.com/docs/free, read 2026-12-18). A phone call that
 * arrives while the server sleeps fails: the carrier gives up before we answer. Every 5 minutes this
 * job calls the server's own public /live address, so it never reaches 15 idle minutes.
 *
 * - Address: KEEP_ALIVE_URL when set, otherwise Render's own RENDER_EXTERNAL_URL + "/live" (Render
 *   sets that variable on every web service). Nothing to configure on Render.
 * - Off with KEEP_ALIVE=off (for example once on a paid plan, where services do not idle; it is
 *   harmless to leave on). Never runs in tests or local development without an address.
 * - The request leaves the server and comes back through Render's public edge, which is what Render
 *   counts as inbound traffic. One tiny GET every 5 minutes is far from the "uncommonly high volume
 *   of traffic" that can suspend a free service.
 * - It cannot wake a server that is already asleep (nothing runs then). A restart starts it again
 *   with the server. For waking and outage alerts, add an external monitor (RUNBOOK).
 * - Quiet: one line at start, a warning only when a ping fails, recovery logged once.
 */
import { logger } from '../utils/logger';

export const KEEP_ALIVE_INTERVAL_MS = 5 * 60 * 1000;
const PING_TIMEOUT_MS = 10_000;

type EnvLike = Record<string, string | undefined>;

/** The address to ping, or null when the keep-alive must not run. */
export function resolveKeepAliveUrl(env: EnvLike = process.env): string | null {
  if (String(env.KEEP_ALIVE || '').trim().toLowerCase() === 'off') return null;
  if (env.NODE_ENV === 'test') return null;
  const explicit = String(env.KEEP_ALIVE_URL || '').trim();
  const renderBase = String(env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
  const candidate = explicit || (renderBase ? `${renderBase}/live` : '');
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** One ping. Resolves true on a 2xx answer; never throws. */
export async function pingOnce(url: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { 'User-Agent': 'claritiy-keepalive/1', 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(PING_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

let timer: NodeJS.Timeout | null = null;

/** Starts the 5-minute ping (once). Returns the address used, or null when not started. */
export function startKeepAlive(opts: { env?: EnvLike; intervalMs?: number; fetchImpl?: typeof fetch } = {}): string | null {
  if (timer) return null;
  const url = resolveKeepAliveUrl(opts.env);
  if (!url) return null;
  const intervalMs = opts.intervalMs ?? KEEP_ALIVE_INTERVAL_MS;
  let failing = false;
  const run = async () => {
    const ok = await pingOnce(url, opts.fetchImpl);
    if (!ok && !failing) logger.warn('KeepAlive: ping failed (the server may idle on the free plan)', { url });
    if (ok && failing) logger.info('KeepAlive: ping working again', { url });
    failing = !ok;
  };
  timer = setInterval(() => { void run(); }, intervalMs);
  timer.unref?.();
  logger.info('KeepAlive: pinging every few minutes so the server never idles', { url, everySeconds: Math.round(intervalMs / 1000) });
  return url;
}

/** Tests and graceful shutdown. */
export function stopKeepAlive(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
