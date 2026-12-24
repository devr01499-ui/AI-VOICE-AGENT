import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { VobizSubAccountService, SUB_ACCOUNT_MISSING_MODE } from './VobizSubAccountService';
import { PlatformConfigService } from './PlatformConfigService';
import { ADMIN_EMAIL } from '../config/constants';

/**
 * Picks up Vobiz KYC results for customers still under review (owner report 2026-11-25: approvals
 * took too long). Vobiz reviews each customer's own KYC (customer_use). Before this job the result
 * reached Claritiy only if Vobiz's webhook arrived, or when the customer happened to open Calling
 * Config; otherwise the account stayed "pending", calls stayed blocked and the number stayed off.
 *
 * Every run checks the least recently checked pending sub-accounts. refreshKyc reads Vobiz's
 * documented KYC status endpoint, stores the verdict (only the user's OWN customer_use KYC counts),
 * updates KYC-gated numbers and activates them. A real change to verified/failed is announced once,
 * exactly like the webhook path (the email itself is de-duplicated by kyc_email_logs).
 * Simulated (SA_MOCK_) sub-accounts are skipped. The owner's account is the carrier's main account:
 * every run, refreshKyc keeps its row and KYC-gated numbers verified without asking the carrier.
 */
const BATCH = 50;
const PAUSE_MS = 200;

export async function refreshPendingVobizKyc(
  service: VobizSubAccountService = new VobizSubAccountService(),
  opts: { limit?: number; pauseMs?: number; userIds?: string[] } = {},
): Promise<{ checked: number; changed: number }> {
  const only = opts.userIds ? { id: { in: opts.userIds } } : {};
  // The owner's account is the carrier's main account: refreshKyc keeps its row and its KYC-gated
  // numbers verified without a carrier call (a handful of accounts, checked every run).
  const owners = await prisma.user.findMany({ where: { ...only, OR: [{ accountType: 'admin' }, { email: ADMIN_EMAIL }] }, select: { id: true } });
  for (const o of owners) await service.refreshKyc(o.id, 'kyc_poll').catch((err) => logger.warn('VobizKycStatusPoll: owner refresh failed', { userId: o.id, error: String(err) }));

  const pending = await prisma.vobizSubAccount.findMany({
    where: {
      kycStatus: 'pending',
      // Simulated rows, and rows the carrier said it does not have, are never asked about again.
      AND: [{ NOT: { authId: { startsWith: 'SA_MOCK_' } } }, { NOT: { kycMode: SUB_ACCOUNT_MISSING_MODE } }],
      user: { is: { accountType: { not: 'admin' }, email: { not: ADMIN_EMAIL } } },
      ...(opts.userIds ? { userId: { in: opts.userIds } } : {}),
    },
    // Least recently checked first, so one account the carrier keeps refusing never blocks the rest.
    orderBy: { updatedAt: 'asc' },
    take: opts.limit ?? BATCH,
    select: { id: true, userId: true, kycStatus: true },
  });

  let changed = 0;
  for (const sub of pending) {
    try {
      // refreshKyc stores, audits and notifies a change; on a carrier error it changes nothing.
      const result = await service.refreshKyc(sub.userId, 'kyc_poll');
      if (result?.changed) {
        changed++;
        logger.info('VobizKycStatusPoll: KYC result picked up from Vobiz', { userId: sub.userId, kycStatus: result.kycStatus });
      }
    } catch (err) {
      logger.warn('VobizKycStatusPoll: check failed; retried on a later run', { userId: sub.userId, error: String(err) });
    }
    // Moves this account to the back of the queue even when the carrier did not answer.
    await prisma.vobizSubAccount.update({ where: { id: sub.id }, data: { updatedAt: new Date() } }).catch(() => {});
    const pause = opts.pauseMs ?? PAUSE_MS;
    if (pause > 0) await new Promise((r) => setTimeout(r, pause));
  }
  if (changed) logger.info('VobizKycStatusPoll: run finished', { checked: pending.length, changed });
  return { checked: pending.length + owners.length, changed };
}

/**
 * One scheduled run. Customers now connect their own carrier account and do KYC there (BYOC), so
 * Claritiy has no sub-accounts to check unless the owner turns platform-bought numbers back on
 * (Admin > Control Panel, switch managedNumbers, OFF by default). While it is off, nothing is sent
 * to the carrier (Vobiz support 2026-12-24: ~8,000 failed KYC status calls a day for 27 leftover
 * test sub-accounts). The switch is read on every run, so turning it on resumes the checks.
 */
export async function runScheduledVobizKycPoll(
  service?: VobizSubAccountService,
): Promise<{ checked: number; changed: number; skipped?: 'managed_numbers_off' }> {
  if (!PlatformConfigService.getSwitches().managedNumbers) return { checked: 0, changed: 0, skipped: 'managed_numbers_off' };
  return refreshPendingVobizKyc(service);
}

let timer: NodeJS.Timeout | null = null;

/** Every 5 minutes (first run 1 minute after boot) while managed numbers are on. */
export function startVobizKycStatusPoll(intervalMs = 5 * 60 * 1000): void {
  if (timer) return;
  const run = () => runScheduledVobizKycPoll().catch((err) => logger.warn('VobizKycStatusPoll: run skipped', { error: String(err) }));
  setTimeout(run, 60 * 1000).unref?.();
  timer = setInterval(run, intervalMs);
  timer.unref?.();
}
