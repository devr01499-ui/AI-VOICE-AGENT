import { env } from '../config/env';
import { logger } from './logger';

/**
 * The customer site that every link or redirect made by the server points to (carrier KYC return,
 * DigiLocker return, Google Calendar return, support-view links).
 *
 * Live client 2026-12-16: FRONTEND_URL on Render still named an old, deleted Vercel deployment, so
 * a customer who finished KYC on the carrier's page landed on "404 DEPLOYMENT_NOT_FOUND". In
 * production only our own domain is accepted; anything else falls back to the canonical site and
 * raises one admin alert, so a stale setting can never send customers to a dead page again.
 */
export const CANONICAL_SITE_URL = 'https://www.claritiy.com';
const OWN_SITE_HOSTS = new Set(['www.claritiy.com', 'claritiy.com']);

export function resolveSiteUrl(frontendUrl: unknown, nodeEnv: unknown): { url: string; rejected: boolean } {
  const raw = String(frontendUrl || '').trim().replace(/\/+$/, '');
  if (nodeEnv !== 'production') return { url: raw || CANONICAL_SITE_URL, rejected: false };
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' && OWN_SITE_HOSTS.has(u.hostname.toLowerCase())) return { url: `https://${u.hostname.toLowerCase()}`, rejected: false };
  } catch { /* not a URL: fall back below */ }
  return { url: CANONICAL_SITE_URL, rejected: true };
}

let alerted = false;
export function siteUrl(): string {
  const r = resolveSiteUrl(env.FRONTEND_URL, env.NODE_ENV);
  if (r.rejected && !alerted) {
    alerted = true;
    logger.error('[ADMIN_ALERT][FRONTEND_URL] FRONTEND_URL is not our site; customer links use the canonical site instead. Set FRONTEND_URL=https://www.claritiy.com on Render.', {
      configuredHost: (() => { try { return new URL(String(env.FRONTEND_URL)).hostname; } catch { return 'invalid'; } })(),
      using: r.url,
    });
  }
  return r.url;
}
