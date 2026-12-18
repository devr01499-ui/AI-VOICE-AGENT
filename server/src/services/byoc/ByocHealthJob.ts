/**
 * Every 30 minutes, for each ACTIVE connected carrier account (bring your own carrier):
 *  - reads the balance; below the carrier's own low-balance threshold (else Rs 200 / USD 2) the customer is
 *    told once a day to top up at the carrier (calls stop when their carrier wallet is empty);
 *  - keys refused (401) -> the connection is marked invalid_credentials and the customer is asked to
 *    reconnect (calls on its numbers are refused politely until then);
 *  - our application still exists and numbers linked in Claritiy are attached to it (re-attached
 *    when the customer changed it in their console);
 *  - a linked number the carrier no longer lists (released by the customer) is taken out of service.
 * One slow account never stalls the others: every carrier request has its own timeout.
 */
import { prisma } from '../../lib/prisma';
import { logger } from '../../utils/logger';
import { EncryptionService } from '../../utils/EncryptionService';
import { NotificationService } from '../NotificationService';
import { CarrierApiError, applicationNameFor } from './types';
import { carrierClient, carrierSpec, isByocProvider } from './carriers';
import { connectionWebhookUrls, BYOC_PROVIDERS } from './CarrierConnectionService';

export const BYOC_HEALTH_INTERVAL_MS = 30 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ByocHealthReport { checked: number; invalid: number; lowBalance: number; reattached: number; removed: number; errors: number }

export async function checkConnection(connectionId: string, now = new Date()): Promise<Partial<ByocHealthReport>> {
  const out: Partial<ByocHealthReport> = { invalid: 0, lowBalance: 0, reattached: 0, removed: 0 };
  const row = await prisma.carrierConnection.findFirst({ where: { id: connectionId, status: 'active' } });
  if (!row || !row.authTokenEnc || !isByocProvider(row.provider)) return out;
  const token = EncryptionService.decryptWithMetadata(row.authTokenEnc).plaintext;
  const client = carrierClient(row.provider, row.authId, token);

  // 1. Keys and balance.
  try {
    const bal = await client.getBalance();
    const value = bal.availableBalance ?? bal.balance;
    const threshold = bal.lowBalanceThreshold && bal.lowBalanceThreshold > 0 ? bal.lowBalanceThreshold : carrierSpec(row.provider).defaultLowBalance;
    const low = value !== null && value < threshold;
    const warnDue = low && (!row.lowBalanceAt || now.getTime() - row.lowBalanceAt.getTime() >= DAY_MS);
    await prisma.carrierConnection.update({
      where: { id: row.id },
      data: {
        lastBalance: value, balanceCurrency: bal.currency, lastHealthAt: now, lastHealthError: null,
        lowBalanceAt: low ? (warnDue ? now : row.lowBalanceAt) : null,
      },
    });
    if (warnDue) {
      out.lowBalance = 1;
      await NotificationService.createInAppNotification({
        userId: row.userId,
        type: 'CARRIER_BALANCE_LOW',
        title: 'Top up your carrier balance',
        severity: 'warning',
        isImportant: true,
        message: `Your carrier balance is low (${bal.currency} ${value?.toFixed(2)}). Calls stop when it runs out. Add balance in your carrier console; nothing changes in Claritiy.`,
        metadata: { actionUrl: '/dashboard/numbers' },
      }).catch(() => {});
    }
  } catch (err) {
    if (err instanceof CarrierApiError && err.kind === 'invalid_credentials') {
      out.invalid = 1;
      await prisma.carrierConnection.update({
        where: { id: row.id },
        data: { status: 'invalid_credentials', lastHealthAt: now, lastHealthError: 'The carrier stopped accepting the saved keys.' },
      });
      await NotificationService.createInAppNotification({
        userId: row.userId,
        type: 'CARRIER_DISCONNECTED',
        title: 'Reconnect your carrier account',
        severity: 'error',
        isImportant: true,
        message: 'Your carrier account stopped accepting the keys saved in Claritiy (they may have been changed). Calls on your number are paused until you paste fresh keys in Phone Numbers.',
        metadata: { actionUrl: '/dashboard/numbers' },
      }).catch(() => {});
      logger.warn('[BYOC] connection keys refused; marked invalid', { userId: row.userId, connectionId: row.id });
      return out;
    }
    await prisma.carrierConnection.update({ where: { id: row.id }, data: { lastHealthAt: now, lastHealthError: err instanceof Error ? err.message.slice(0, 200) : 'check failed' } }).catch(() => {});
    throw err;
  }

  // 2. Our application and the linked numbers.
  const linked = await prisma.phoneNumber.findMany({ where: { userId: row.userId, connectionId: row.id, status: 'active' } });
  if (!linked.length) return out;
  const carrierNumbers = await client.listNumbers();
  const byNumber = new Map(carrierNumbers.map((n) => [n.e164, n]));
  let appId = row.applicationId;
  const apps = await client.listApplications();
  if (!appId || !apps.some((a) => a.appId === appId)) {
    const urls = connectionWebhookUrls(row.id, row.provider);
    const named = apps.find((a) => a.appName === applicationNameFor(row.id));
    appId = named ? named.appId : await client.createApplication({ appName: applicationNameFor(row.id), answerUrl: urls.answer, hangupUrl: urls.hangup });
    if (named) await client.updateApplication(appId, { answerUrl: urls.answer, hangupUrl: urls.hangup });
    await prisma.carrierConnection.update({ where: { id: row.id }, data: { applicationId: appId } });
  }
  for (const p of linked) {
    const c = byNumber.get(p.phoneNumber);
    if (!c || c.status === 'released') {
      out.removed = (out.removed || 0) + 1;
      await prisma.inboundConfig.deleteMany({ where: { phoneNumberId: p.id } });
      await prisma.phoneNumber.update({ where: { id: p.id }, data: { status: 'disconnected', inboundLinkedAt: null } });
      await NotificationService.createInAppNotification({
        userId: row.userId,
        type: 'CARRIER_NUMBER_GONE',
        title: 'A number left your carrier account',
        severity: 'warning',
        isImportant: true,
        message: `${p.phoneNumber} is no longer on your carrier account, so Claritiy stopped using it. Connect another number in Phone Numbers.`,
        metadata: { actionUrl: '/dashboard/numbers' },
      }).catch(() => {});
      continue;
    }
    if (c.applicationId !== appId) {
      try {
        await client.attachNumber(p.phoneNumber, appId!);
        await prisma.phoneNumber.update({ where: { id: p.id }, data: { inboundLinkedAt: now } });
        out.reattached = (out.reattached || 0) + 1;
      } catch (err) {
        logger.warn('[BYOC] re-attach failed', { connectionId: row.id, error: err instanceof Error ? err.message : String(err) });
      }
    } else if (!p.inboundLinkedAt) {
      await prisma.phoneNumber.update({ where: { id: p.id }, data: { inboundLinkedAt: now } });
    }
  }
  return out;
}

export async function runByocHealthCheck(limit = 200): Promise<ByocHealthReport> {
  const report: ByocHealthReport = { checked: 0, invalid: 0, lowBalance: 0, reattached: 0, removed: 0, errors: 0 };
  const rows = await prisma.carrierConnection.findMany({
    where: { provider: { in: [...BYOC_PROVIDERS] }, status: 'active' },
    select: { id: true },
    orderBy: { lastHealthAt: { sort: 'asc', nulls: 'first' } },
    take: limit,
  });
  for (const r of rows) {
    report.checked++;
    try {
      const o = await checkConnection(r.id);
      report.invalid += o.invalid || 0;
      report.lowBalance += o.lowBalance || 0;
      report.reattached += o.reattached || 0;
      report.removed += o.removed || 0;
    } catch (err) {
      report.errors++;
      logger.warn('[BYOC] health check failed for one connection', { connectionId: r.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (rows.length) logger.info('[BYOC] health run finished', { ...report });
  return report;
}

let timer: NodeJS.Timeout | null = null;

/** Every 30 minutes (first run 3 minutes after boot). */
export function startByocHealthJob(intervalMs = BYOC_HEALTH_INTERVAL_MS): void {
  if (timer || process.env.NODE_ENV === 'test') return;
  const run = () => runByocHealthCheck().catch((err) => logger.warn('[BYOC] health run skipped', { error: String(err) }));
  setTimeout(run, 3 * 60 * 1000).unref?.();
  timer = setInterval(run, intervalMs);
  timer.unref?.();
}
