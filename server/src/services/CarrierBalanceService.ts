/**
 * The Vobiz main (master) account's wallet balance, for the admin console, plus a low-balance alert
 * (owner 2026-12-12: "check how much balance is in the Vobiz main account"; customers' number claims
 * are paid from that account, so a low balance makes claims fail).
 *
 * - Read with the documented call GET {base}/api/v1/Account/{auth_id}/balance/INR (Vobiz docs,
 *   www.vobiz.ai/docs/account/balance.md, read 2026-12-12): fields balance, available_balance,
 *   currency. Server-side only, with the server's own credentials; the browser never sees them, and
 *   neither the auth id nor the token is ever returned or logged.
 * - Cached for a minute (one call however many staff open the page); a forced refresh is limited to
 *   one per 15 seconds. 10 s timeout. A failure is reported plainly, never as a zero balance.
 * - Low-balance alert: the owner sets the level in the console (admin_settings key
 *   platform.carrierBalance, audited; default Rs 500). A background check every 30 minutes opens ONE
 *   internal alert (system_alerts, type CARRIER_BALANCE_LOW, userId null: never in a customer's
 *   bell), logs [ADMIN_ALERT][CARRIER_BALANCE] and emails the owner(s) once. When the balance is
 *   back above the level the alert is closed by itself.
 */
import { Resend } from 'resend';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { withAudit } from '../admin/audit';
import type { StaffContext } from '../middleware/requireStaff';

export const CARRIER_BALANCE_SETTING_KEY = 'platform.carrierBalance';
export const CARRIER_BALANCE_ALERT_TYPE = 'CARRIER_BALANCE_LOW';
export const DEFAULT_LOW_BALANCE_INR = 500;
export const MAX_LOW_BALANCE_INR = 10_000_000;
const CACHE_MS = 60_000;
const MIN_REFRESH_GAP_MS = 15_000;
const TIMEOUT_MS = 10_000;

export interface MasterBalance {
  /** False when the server has no carrier credentials (nothing was asked). */
  configured: boolean;
  /** True when the carrier answered with a balance. */
  ok: boolean;
  balance: number | null;
  availableBalance: number | null;
  currency: string;
  checkedAt: string;
  /** Plain words for the console when ok is false. */
  error: string | null;
}

let cache: { at: number; value: MasterBalance } | null = null;
let inFlight: Promise<MasterBalance> | null = null;

export function resetCarrierBalanceForTests(): void {
  cache = null;
  inFlight = null;
}

function creds() {
  const authId = String(env.VOBIZ_AUTH_ID || '').trim();
  const authToken = String(env.VOBIZ_AUTH_TOKEN || '').trim();
  const configured = Boolean(authId && authToken && !authId.toLowerCase().includes('placeholder'));
  const base = `${String(env.VOBIZ_API_URL || 'https://api.vobiz.ai').trim().replace(/\/+$/, '').replace(/\/api\/v1$/i, '')}/api/v1`;
  return { authId, authToken, configured, base };
}

function failed(error: string, configured = true): MasterBalance {
  return { configured, ok: false, balance: null, availableBalance: null, currency: 'INR', checkedAt: new Date().toISOString(), error };
}

function money(v: unknown): number | null {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

async function fetchFromCarrier(): Promise<MasterBalance> {
  const c = creds();
  if (!c.configured) return failed('The carrier account is not set up on the server (VOBIZ_AUTH_ID / VOBIZ_AUTH_TOKEN).', false);
  try {
    const res = await fetch(`${c.base}/Account/${encodeURIComponent(c.authId)}/balance/INR`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Auth-ID': c.authId, 'X-Auth-Token': c.authToken },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      logger.warn('[CARRIER_BALANCE] the carrier refused the balance request', { status: res.status });
      return failed(res.status === 401 || res.status === 403
        ? 'The carrier refused the server\'s credentials (check VOBIZ_AUTH_ID / VOBIZ_AUTH_TOKEN on Render).'
        : `The carrier answered with an error (HTTP ${res.status}). Try again in a minute.`);
    }
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    const balance = money(data?.balance);
    const availableBalance = money(data?.available_balance);
    if (balance === null && availableBalance === null) {
      logger.warn('[CARRIER_BALANCE] the carrier answer had no balance field');
      return failed('The carrier answered without a balance. Check it in the carrier console.');
    }
    const currency = typeof data?.currency === 'string' && /^[A-Z]{3}$/.test(data.currency) ? data.currency : 'INR';
    return { configured: true, ok: true, balance, availableBalance, currency, checkedAt: new Date().toISOString(), error: null };
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    logger.warn('[CARRIER_BALANCE] balance request failed', { reason: timedOut ? 'timeout' : 'network' });
    return failed(timedOut ? 'The carrier did not answer within 10 seconds. Try again in a minute.' : 'The carrier could not be reached. Try again in a minute.');
  }
}

/** The main account's balance (cached a minute; fresh=true re-asks, at most once per 15 s). */
export async function getMasterBalance(opts: { fresh?: boolean } = {}): Promise<MasterBalance> {
  const age = cache ? Date.now() - cache.at : Infinity;
  if (cache && (age < (opts.fresh ? MIN_REFRESH_GAP_MS : CACHE_MS))) return cache.value;
  if (!inFlight) {
    inFlight = fetchFromCarrier()
      .then((value) => { cache = { at: Date.now(), value }; return value; })
      .finally(() => { inFlight = null; });
  }
  return inFlight;
}

/** The spendable amount when the carrier gives it, else the ledger balance. */
export function spendable(b: MasterBalance): number | null {
  return b.availableBalance ?? b.balance;
}

// ─── Low-balance level (owner setting) ───

function thresholdOf(stored: unknown): number {
  const v = (stored as any)?.lowBalanceInr;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_LOW_BALANCE_INR ? v : DEFAULT_LOW_BALANCE_INR;
}

export async function getLowBalanceThreshold(): Promise<number> {
  const row = await prisma.adminSetting.findUnique({ where: { key: CARRIER_BALANCE_SETTING_KEY } });
  return thresholdOf(row?.value);
}

export function validateLowBalanceThreshold(v: unknown): number | null {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= MAX_LOW_BALANCE_INR ? n : null;
}

export async function saveLowBalanceThreshold(
  value: unknown,
  ctx: { staff: StaffContext; reason: string; ip?: string; userAgent?: string; requestId?: string },
): Promise<{ ok: true; value: number } | { ok: false; errors: string[] }> {
  const next = validateLowBalanceThreshold(value);
  if (next === null) return { ok: false, errors: [`The alert level must be a whole number of rupees from 0 to ${MAX_LOW_BALANCE_INR.toLocaleString('en-IN')}.`] };
  await withAudit(
    { ...ctx, action: 'platform:carrier_balance_alert_level', targetType: 'AdminSetting', targetId: CARRIER_BALANCE_SETTING_KEY },
    async (tx) => {
      const row = await tx.adminSetting.findUnique({ where: { key: CARRIER_BALANCE_SETTING_KEY } });
      const before = thresholdOf(row?.value);
      await tx.adminSetting.upsert({
        where: { key: CARRIER_BALANCE_SETTING_KEY },
        create: { key: CARRIER_BALANCE_SETTING_KEY, value: { lowBalanceInr: next }, updatedBy: ctx.staff.email },
        update: { value: { lowBalanceInr: next }, updatedBy: ctx.staff.email },
      });
      return { result: null, before: { lowBalanceInr: before }, after: { lowBalanceInr: next } };
    },
  );
  return { ok: true, value: next };
}

export async function openLowBalanceAlert() {
  return prisma.systemAlert.findFirst({
    where: { type: CARRIER_BALANCE_ALERT_TYPE, userId: null, isResolved: false },
    orderBy: { createdAt: 'desc' },
    select: { id: true, createdAt: true, message: true },
  });
}

/** What the console card shows. */
export async function carrierBalanceView(opts: { fresh?: boolean } = {}) {
  const [balance, lowBalanceInr, alert] = await Promise.all([getMasterBalance(opts), getLowBalanceThreshold(), openLowBalanceAlert()]);
  const amount = spendable(balance);
  return {
    ...balance,
    lowBalanceInr,
    low: balance.ok && amount !== null && amount < lowBalanceInr,
    openAlert: alert ? { id: alert.id, createdAt: alert.createdAt.toISOString() } : null,
  };
}

// ─── Background check ───

const inr = (n: number) => `Rs ${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

async function emailOwners(subject: string, text: string): Promise<number> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return 0;
  const owners = await prisma.staffUser.findMany({ where: { role: 'owner', status: { not: 'disabled' } }, select: { email: true } });
  let sent = 0;
  for (const o of owners) {
    try {
      const r = await new Resend(key).emails.send({
        from: process.env.RESEND_FROM_EMAIL || 'Claritiy Voice <notifications@claritiy.com>',
        to: o.email,
        subject,
        text,
      });
      if (!(r as any)?.error) sent++;
    } catch (err) {
      logger.warn('[CARRIER_BALANCE] alert email failed (the alert is still in the console)', { error: String(err).slice(0, 160) });
    }
  }
  return sent;
}

/**
 * One check: opens one alert when the balance is under the level (and none is open), closes open
 * alerts when it is back above. A failed read changes nothing.
 */
export async function checkCarrierBalance(): Promise<'not_configured' | 'unavailable' | 'alert_opened' | 'alert_already_open' | 'alert_closed' | 'ok'> {
  const balance = await getMasterBalance({ fresh: true });
  if (!balance.configured) return 'not_configured';
  const amount = spendable(balance);
  if (!balance.ok || amount === null) return 'unavailable';
  const level = await getLowBalanceThreshold();

  if (amount >= level) {
    const closed = await prisma.systemAlert.updateMany({
      where: { type: CARRIER_BALANCE_ALERT_TYPE, userId: null, isResolved: false },
      data: { isResolved: true },
    });
    if (closed.count) logger.info('[CARRIER_BALANCE] balance back above the alert level; alert closed', { balance: amount, level });
    return closed.count ? 'alert_closed' : 'ok';
  }

  // Under the level: open one alert. The settings row is locked so two servers cannot both open one.
  const opened = await prisma.$transaction(async (tx) => {
    await tx.adminSetting.upsert({
      where: { key: CARRIER_BALANCE_SETTING_KEY },
      create: { key: CARRIER_BALANCE_SETTING_KEY, value: { lowBalanceInr: level } },
      update: {},
    });
    await tx.$executeRaw`SELECT 1 FROM admin_settings WHERE key = ${CARRIER_BALANCE_SETTING_KEY} FOR UPDATE`;
    const open = await tx.systemAlert.findFirst({ where: { type: CARRIER_BALANCE_ALERT_TYPE, userId: null, isResolved: false }, select: { id: true } });
    if (open) return null;
    return tx.systemAlert.create({
      data: {
        userId: null, // internal: never shown in any customer's bell
        type: CARRIER_BALANCE_ALERT_TYPE,
        title: 'Carrier main account balance is low',
        message: `The carrier main account has ${inr(amount)} left (alert level ${inr(level)}). Customers' number claims are paid from it and fail when it runs out. Top it up in the carrier console.`,
        severity: 'critical',
        metadata: JSON.stringify({ balance: amount, level, currency: balance.currency, checkedAt: balance.checkedAt }),
      },
      select: { id: true },
    });
  });
  if (!opened) return 'alert_already_open';

  logger.error('[ADMIN_ALERT][CARRIER_BALANCE] carrier main account balance is under the alert level', { alertId: opened.id, balance: amount, level });
  const sent = await emailOwners(
    `Carrier main account balance is low: ${inr(amount)} left`,
    [
      `The carrier main account balance is ${inr(amount)}, under your alert level of ${inr(level)}.`,
      'Customers\' phone number claims are paid from this account and fail when it runs out.',
      '',
      'Top it up in the carrier console. The alert closes by itself once the balance is back above the level.',
      'You can change the alert level in the admin console > Control Panel.',
    ].join('\n'),
  ).catch(() => 0);
  logger.info('[CARRIER_BALANCE] low-balance alert opened', { alertId: opened.id, emailsSent: sent });
  return 'alert_opened';
}

let timer: NodeJS.Timeout | null = null;

/** Every 30 minutes (first run 3 minutes after boot). No carrier credentials: nothing is asked. */
export function startCarrierBalanceWatch(intervalMs = 30 * 60 * 1000): void {
  if (timer) return;
  const run = () => checkCarrierBalance().catch((err) => logger.warn('[CARRIER_BALANCE] check skipped', { error: String(err).slice(0, 160) }));
  setTimeout(run, 3 * 60 * 1000).unref?.();
  timer = setInterval(run, intervalMs);
  timer.unref?.();
}
