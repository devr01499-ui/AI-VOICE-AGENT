import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { getWebhookSigningSecret } from '../utils/security';

// Sliding window replay cache: stores { replayKey => expiresAt timestamp }
const vobizReplayCache = new Map<string, number>();
const REPLAY_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_TIMESTAMP_DRIFT_SEC = 300; // 5 minutes

function cleanupExpiredNonces(): void {
  const now = Date.now();
  for (const [key, expiresAt] of vobizReplayCache.entries()) {
    if (now >= expiresAt) {
      vobizReplayCache.delete(key);
    }
  }
}

/**
 * Constant-time string / buffer comparison to defend against timing side-channels.
 */
function timingSafeCompare(computed: string, received: string): boolean {
  try {
    const bufA = Buffer.from(computed, 'utf8');
    const bufB = Buffer.from(received, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

/**
 * The callback URLs Vobiz may have signed, without the query string (Vobiz docs, "Validating
 * callbacks": baseURL = callback URL with the query removed). Behind Render's proxy the request
 * arrives on an internal host, so the public URL the carrier called is rebuilt from PUBLIC_URL
 * first, then from the forwarded host/scheme.
 */
function candidateBaseUrls(req: Request): string[] {
  const path = String(req.originalUrl || `${req.baseUrl || ''}${req.path || ''}`).split('?')[0];
  const urls: string[] = [];
  const publicUrl = String(env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (publicUrl) urls.push(`${publicUrl}${path}`);
  const fwdProto = String(req.header('x-forwarded-proto') || '').split(',')[0].trim();
  const fwdHost = String(req.header('x-forwarded-host') || '').split(',')[0].trim();
  const host = fwdHost || (typeof req.get === 'function' ? req.get('host') : req.header('host')) || '';
  if (host) {
    urls.push(`${fwdProto || req.protocol || 'https'}://${host}${path}`);
    urls.push(`https://${host}${path}`);
  }
  return Array.from(new Set(urls));
}

/**
 * Documented Vobiz voice-callback signatures (answer, hangup, status): V3 = base64(HMAC-SHA256(token,
 * baseURL + "." + nonce)), V2 = base64(HMAC-SHA256(token, baseURL + nonce)). A main-account call is
 * signed with the main token in the plain headers; a customer sub-account call is signed with the
 * sub-account token in the plain headers AND with the main token in the -MA- headers, so the main
 * token we hold verifies both. Returns the nonce that was verified, or null.
 */
function verifyDocumentedSignature(req: Request, onlyTokens?: string[]): string | null {
  const tokens = (onlyTokens ?? [env.VOBIZ_AUTH_TOKEN, process.env.TELEPHONY_AUTH_TOKEN]).map((t) => String(t || '').trim()).filter(Boolean);
  if (!tokens.length) return null;
  const variants: Array<{ sig: string; nonce: string; dot: boolean }> = [
    { sig: 'X-Vobiz-Signature-MA-V3', nonce: 'X-Vobiz-Signature-MA-V3-Nonce', dot: true },
    { sig: 'X-Vobiz-Signature-V3', nonce: 'X-Vobiz-Signature-V3-Nonce', dot: true },
    { sig: 'X-Vobiz-Signature-MA-V2', nonce: 'X-Vobiz-Signature-MA-V2-Nonce', dot: false },
    { sig: 'X-Vobiz-Signature-V2', nonce: 'X-Vobiz-Signature-V2-Nonce', dot: false },
  ];
  const baseUrls = candidateBaseUrls(req);
  for (const v of variants) {
    const received = String(req.header(v.sig) || '').trim();
    if (!received) continue;
    // The -MA- nonce header is not named in the docs' examples: fall back to the plain one.
    const nonce = String(req.header(v.nonce) || req.header(v.dot ? 'X-Vobiz-Signature-V3-Nonce' : 'X-Vobiz-Signature-V2-Nonce') || '').trim();
    if (!nonce) continue;
    const sigs = received.split(',').map((s) => s.trim()).filter(Boolean);
    for (const token of tokens) {
      for (const base of baseUrls) {
        const expected = crypto.createHmac('sha256', token).update(v.dot ? `${base}.${nonce}` : `${base}${nonce}`).digest('base64');
        if (sigs.some((s) => timingSafeCompare(expected, s))) return nonce;
      }
    }
  }
  return null;
}

/**
 * Clears the replay cache for automated test suites.
 */
export function clearVobizReplayCacheForTesting(): void {
  vobizReplayCache.clear();
}

/**
 * Middleware enforcing cryptographic HMAC-SHA256 signature verification or Bearer Token authentication
 * on all Vobiz webhook callbacks. Includes timestamp freshness verification and sliding window replay defense.
 * Unauthenticated or replayed requests are rejected with HTTP 401 / 403.
 */
export const verifyVobizWebhook = (req: Request, res: Response, next: NextFunction): void => {
  // Documented KYC webhooks send "sha256=<hex>" (HMAC-SHA256 of the raw body); older ones bare hex.
  const sig = (req.header('X-Vobiz-Signature') || '').trim().replace(/^sha256=/i, '');
  const token = (req.header('X-Vobiz-Token') || req.header('Authorization') || req.header('authorization') || '').trim();
  const secret = getWebhookSigningSecret();

  // 1. Timestamp Freshness Verification (Clock Drift / Expiry Defense)
  const timestampHeader = req.header('X-Vobiz-Timestamp') || req.header('X-Timestamp') || req.header('x-vobiz-timestamp');
  if (timestampHeader) {
    const parsedTs = parseInt(timestampHeader, 10);
    if (!isNaN(parsedTs)) {
      const epochSec = parsedTs > 1e11 ? Math.floor(parsedTs / 1000) : parsedTs;
      const nowSec = Math.floor(Date.now() / 1000);
      if (Math.abs(nowSec - epochSec) > MAX_TIMESTAMP_DRIFT_SEC) {
        logger.warn('Vobiz Webhook: Timestamp expired or clock drift exceeded', {
          epochSec,
          nowSec,
          driftSec: Math.abs(nowSec - epochSec),
          ip: req.ip,
        });
        res.status(401).json({ success: false, error: 'Unauthorized: Webhook timestamp expired' });
        return;
      }
    }
  }

  // 2. Extract Replay Key / Nonce
  cleanupExpiredNonces();
  const nonce = (
    req.header('X-Vobiz-Signature-V3-Nonce') ||
    req.header('X-Vobiz-Signature-V2-Nonce') ||
    req.header('X-Vobiz-Signature-MA-V3-Nonce') ||
    req.header('X-Vobiz-Signature-MA-V2-Nonce') ||
    req.header('X-Vobiz-Nonce') ||
    req.header('x-vobiz-nonce') ||
    req.header('X-Vobiz-Event-Id') ||
    req.header('x-vobiz-event-id') ||
    req.body?.EventId ||
    req.body?.eventId
  ) as string | undefined;

  const replayKey = nonce
    ? `nonce:${nonce}`
    : (sig ? `sig:${sig}` : (token ? `tok:${token}:${timestampHeader || ''}` : null));

  // 3. Replay Attack Check
  if (replayKey && vobizReplayCache.has(replayKey)) {
    logger.warn('Vobiz Webhook: Replay attack detected (duplicate webhook received)', {
      replayKey: replayKey.slice(0, 32),
      ip: req.ip,
      path: req.path,
    });
    res.status(403).json({ success: false, error: 'Forbidden: Webhook replay detected' });
    return;
  }

  // 4a. Documented voice-callback signatures (V3/V2, main or sub-account call).
  let authenticated = verifyDocumentedSignature(req) !== null;

  // 4. Cryptographic HMAC-SHA256 Signature Verification
  if (!authenticated && sig && secret) {
    const rawBody = (req as any).rawBody || (typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
    const expected = crypto
      .createHmac('sha256', secret)
      .update(rawBody)
      .digest('hex');

    if (timingSafeCompare(expected, sig)) {
      authenticated = true;
    } else {
      // Also check candidate tokens (e.g. VOBIZ_AUTH_TOKEN)
      const candidateTokens = [env.VOBIZ_AUTH_TOKEN, process.env.TELEPHONY_AUTH_TOKEN].filter(Boolean) as string[];
      for (const candidate of candidateTokens) {
        const altExpected = crypto
          .createHmac('sha256', candidate)
          .update(rawBody)
          .digest('hex');
        if (timingSafeCompare(altExpected, sig)) {
          authenticated = true;
          break;
        }
      }
    }
  }

  // 5. Secret Token Verification (Bearer or Direct Header)
  if (!authenticated && token && secret) {
    const cleanToken = token.startsWith('Bearer ') ? token.slice(7).trim() : token;
    const cleanSecret = secret.trim();
    if (timingSafeCompare(cleanSecret, cleanToken)) {
      authenticated = true;
    } else if (env.VOBIZ_AUTH_TOKEN && timingSafeCompare(env.VOBIZ_AUTH_TOKEN.trim(), cleanToken)) {
      authenticated = true;
    }
  }

  if (authenticated) {
    if (replayKey) {
      vobizReplayCache.set(replayKey, Date.now() + REPLAY_TTL_MS);
    }
    next();
    return;
  }

  // Strict Fail Closed: Reject unauthenticated webhook requests
  logger.warn('Vobiz Webhook: Unauthenticated webhook attempt blocked', {
    hasSig: Boolean(sig),
    hasToken: Boolean(token),
    ip: req.ip,
    path: req.path,
  });
  res.status(401).json({ success: false, error: 'Unauthorized: Invalid or missing webhook credentials' });
};

/**
 * Callbacks of a CUSTOMER's own carrier account (bring your own carrier), on the per-connection path
 * /webhooks/vobiz/c/:connectionId/... Vobiz signs a callback with the token of the account the call
 * belongs to, so only THIS connection's token is accepted (never our main token, never another
 * customer's). Documented V3/V2 signatures only, timing-safe, nonce replay window, fail-closed.
 * On success res.locals.byocConnection = { id, userId }.
 */
export const verifyConnectionVobizWebhook = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const reject = (status: number, reason: string) => {
    logger.warn('Vobiz BYOC webhook rejected', { reason, ip: req.ip, path: req.path });
    res.status(status).type('application/xml').send('<Response><Hangup/></Response>');
  };
  try {
    const connectionId = String(req.params.connectionId || '');
    const { CarrierConnectionService } = await import('../services/byoc/CarrierConnectionService');
    const conn = await CarrierConnectionService.getWebhookToken(connectionId, 'vobiz');
    if (!conn) return reject(403, 'unknown or inactive connection');
    cleanupExpiredNonces();
    const nonce = verifyDocumentedSignature(req, [conn.token]);
    if (!nonce) return reject(401, 'bad signature');
    const replayKey = `byoc:${connectionId}:${nonce}`;
    if (vobizReplayCache.has(replayKey)) return reject(403, 'replay');
    vobizReplayCache.set(replayKey, Date.now() + REPLAY_TTL_MS);
    res.locals.byocConnection = { id: connectionId, userId: conn.userId };
    next();
  } catch (err) {
    logger.error('Vobiz BYOC webhook verification error', { error: err instanceof Error ? err.message : String(err) });
    reject(401, 'verification error');
  }
};
