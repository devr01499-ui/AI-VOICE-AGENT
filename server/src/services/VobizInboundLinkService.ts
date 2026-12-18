import { prisma } from '../lib/prisma';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { ADMIN_EMAIL } from '../config/constants';

/**
 * Inbound calls on Vobiz numbers (buyer-journey audit 2026-12-05). A Vobiz number only rings our
 * agent when it is attached to an Application whose answer_url is our answer webhook. Nothing used
 * to attach a bought number, so inbound calls to a customer's new number never reached Claritiy.
 *
 * Vobiz docs (read 2026-12-05):
 *  - Create an application: POST /api/v1/Account/{auth_id}/Application/ { app_name, answer_url,
 *    answer_method, hangup_url, hangup_method } -> { app_id }
 *  - List applications: GET /api/v1/Account/{auth_id}/Application/?limit&offset -> { objects: [...] }
 *  - Attach a number: POST /api/v1/Account/{auth_id}/numbers/{e164 URL-encoded}/application
 *    { application_id } (re-attaching overwrites the previous binding; 404 = number or app unknown)
 * All calls use the main (MA_) account credentials, as in every documented example.
 *
 * The application is VOBIZ_APPLICATION_ID when set; otherwise one named APP_NAME on the main account
 * is found or created with our answer/hangup URLs (needs an https PUBLIC_URL). A number is marked
 * inboundLinkedAt only when Vobiz confirms; failures are retried by the background job.
 */
export const APP_NAME = 'claritiy_inbound';
const TIMEOUT_MS = 10_000;

let cachedAppId: string | null = null;

export function resetInboundLinkCacheForTests(): void {
  cachedAppId = null;
}

function creds() {
  const authId = String(env.VOBIZ_AUTH_ID || '').trim();
  const authToken = String(env.VOBIZ_AUTH_TOKEN || '').trim();
  const configured = Boolean(authId && authToken && !authId.toLowerCase().includes('placeholder'));
  const base = `${String(env.VOBIZ_API_URL || 'https://api.vobiz.ai').trim().replace(/\/+$/, '').replace(/\/api\/v1$/i, '')}/api/v1`;
  return { authId, authToken, configured, base };
}

function webhookUrls(): { answer: string; hangup: string } | null {
  const publicUrl = String(env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\//i.test(publicUrl)) return null;
  return { answer: `${publicUrl}/api/v2/webhooks/vobiz/answer`, hangup: `${publicUrl}/api/v2/webhooks/vobiz/hangup` };
}

async function vobiz(method: string, path: string, body?: unknown): Promise<{ ok: boolean; status: number; data: any }> {
  const c = creds();
  const res = await fetch(`${c.base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Auth-ID': c.authId, 'X-Auth-Token': c.authToken },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text().catch(() => '');
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 300) }; }
  return { ok: res.ok, status: res.status, data };
}

/** The Application inbound calls must use, found or created once per process. Null when it cannot be. */
export async function resolveInboundApplicationId(): Promise<string | null> {
  if (cachedAppId) return cachedAppId;
  const configured = String(process.env.VOBIZ_APPLICATION_ID || '').trim();
  if (configured) {
    cachedAppId = configured;
    return cachedAppId;
  }
  const c = creds();
  if (!c.configured) return null;
  const urls = webhookUrls();
  if (!urls) {
    logger.error('[ADMIN_ALERT][VOBIZ_INBOUND] PUBLIC_URL must be an https address before inbound calls can be linked to numbers');
    return null;
  }
  const list = await vobiz('GET', `/Account/${encodeURIComponent(c.authId)}/Application/?limit=100&offset=0`);
  if (list.ok) {
    const found = (Array.isArray(list.data?.objects) ? list.data.objects : []).find((a: any) => a?.app_name === APP_NAME && !a?.sub_account);
    if (found?.app_id) {
      if (found.answer_url !== urls.answer) {
        // Our own application: keep its URLs on this server (e.g. after a domain change).
        const upd = await vobiz('POST', `/Account/${encodeURIComponent(c.authId)}/Application/${encodeURIComponent(String(found.app_id))}/`, {
          answer_url: urls.answer, answer_method: 'POST', hangup_url: urls.hangup, hangup_method: 'POST',
        });
        if (!upd.ok) logger.warn('[VOBIZ_INBOUND] could not update the inbound application URLs', { status: upd.status });
      }
      cachedAppId = String(found.app_id);
      return cachedAppId;
    }
  } else {
    logger.warn('[VOBIZ_INBOUND] listing applications failed; trying to create one', { status: list.status });
  }
  const created = await vobiz('POST', `/Account/${encodeURIComponent(c.authId)}/Application/`, {
    app_name: APP_NAME, answer_url: urls.answer, answer_method: 'POST', hangup_url: urls.hangup, hangup_method: 'POST',
  });
  const appId = created.data?.app_id;
  if (!created.ok || !appId) {
    logger.error('[ADMIN_ALERT][VOBIZ_INBOUND] could not create the inbound application at the carrier', { status: created.status, body: JSON.stringify(created.data || {}).slice(0, 300) });
    return null;
  }
  logger.info('[VOBIZ_INBOUND] inbound application created', { appId: String(appId) });
  cachedAppId = String(appId);
  return cachedAppId;
}

/**
 * Attaches one number to the inbound application and records it. Never throws: a failure is logged
 * as an admin alert and retried by the background job. Returns true when Vobiz confirmed.
 */
export async function linkVobizNumberForInbound(phoneNumberId: string): Promise<boolean> {
  try {
    if (!creds().configured) return false; // simulated mode: nothing to link
    const phone = await prisma.phoneNumber.findUnique({ where: { id: phoneNumberId }, select: { id: true, phoneNumber: true, telephonyProvider: true, userId: true } });
    if (!phone || phone.telephonyProvider !== 'vobiz') return false;
    const appId = await resolveInboundApplicationId();
    if (!appId) return false;
    const c = creds();
    const res = await vobiz('POST', `/Account/${encodeURIComponent(c.authId)}/numbers/${encodeURIComponent(phone.phoneNumber)}/application`, { application_id: appId });
    if (!res.ok) {
      logger.error('[ADMIN_ALERT][VOBIZ_INBOUND] carrier refused attaching the number to the inbound application; inbound calls to it will not reach the agent until this succeeds', {
        phoneNumberId: phone.id, userId: phone.userId, status: res.status, body: JSON.stringify(res.data || {}).slice(0, 300),
      });
      return false;
    }
    await prisma.phoneNumber.update({ where: { id: phone.id }, data: { inboundLinkedAt: new Date() } });
    logger.info('[VOBIZ_INBOUND] number attached to the inbound application', { phoneNumberId: phone.id, userId: phone.userId });
    return true;
  } catch (err) {
    logger.warn('[VOBIZ_INBOUND] attaching the number failed; retried later', { phoneNumberId, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/**
 * Attaches customer Vobiz numbers that are not attached yet (new numbers whose first attempt failed,
 * and numbers bought before this existed). The owner's own numbers are left as configured by hand.
 */
export async function linkPendingVobizNumbers(limit = 20): Promise<{ checked: number; linked: number }> {
  if (!creds().configured) return { checked: 0, linked: 0 };
  const rows = await prisma.phoneNumber.findMany({
    where: {
      telephonyProvider: 'vobiz',
      source: 'managed', // numbers on a customer's own account are attached by CarrierConnectionService
      inboundLinkedAt: null,
      status: { in: ['active', 'activation_pending'] },
      user: { is: { accountType: { not: 'admin' }, email: { not: ADMIN_EMAIL } } },
    },
    select: { id: true },
    orderBy: { purchasedAt: 'asc' },
    take: limit,
  });
  let linked = 0;
  for (const r of rows) {
    if (await linkVobizNumberForInbound(r.id)) linked++;
  }
  if (rows.length) logger.info('[VOBIZ_INBOUND] link run finished', { checked: rows.length, linked });
  return { checked: rows.length, linked };
}

let timer: NodeJS.Timeout | null = null;

/** Every 30 minutes (first run 2 minutes after boot). No-op without Vobiz credentials. */
export function startVobizInboundLinkJob(intervalMs = 30 * 60 * 1000): void {
  if (timer) return;
  const run = () => linkPendingVobizNumbers().catch((err) => logger.warn('[VOBIZ_INBOUND] run skipped', { error: String(err) }));
  setTimeout(run, 2 * 60 * 1000).unref?.();
  timer = setInterval(run, intervalMs);
  timer.unref?.();
}
