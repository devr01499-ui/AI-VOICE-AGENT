import { prisma } from '../lib/prisma';
import { ADMIN_EMAIL } from '../config/constants';
import { FREE_TEST_SECONDS } from '../config/plans';
import { getCallableSecondsRemaining } from '../utils/balanceUtils';
import { logger } from '../utils/logger';
import { MinutesService } from './MinutesService';

/**
 * Free test minutes (owner request 2026-12-19): an account on the free plan gets FREE_TEST_SECONDS
 * (30 minutes) once, to try its agents with Run Test on the desktop or with test calls on a phone
 * number the customer connects from their own carrier account. Desktop tests and calls draw from the
 * same 30 minutes; after that a plan is needed.
 *
 * The minutes are an ordinary ledger credit (reason 'free_test'), so every existing meter and cut-off
 * (calls, inbound refusal at 0, the Live session's balance check) applies unchanged. The credit uses
 * one idempotency key per account, so it is applied at most once, however often this runs.
 *
 * Granted lazily, the first time a free account loads its profile, starts a desktop test or places a
 * call. Not eligible: paid accounts, admins, suspended accounts, and any account that has ever bought
 * a plan (a plan_purchase row in the ledger), so a plan that ended does not bring the minutes back.
 */

export const FREE_TEST_LEDGER_REASON = 'free_test' as const;

export function freeTestGrantKey(userId: string): string {
  return `free-test-grant:${userId}`;
}

type GrantUser = {
  id: string;
  email?: string | null;
  accountType?: string | null;
  accountStatus?: string | null;
};

/** True for an account on the free plan (not an admin). Decided on the server only. */
export function isFreePlanAccount(user: { email?: string | null; accountType?: string | null } | null | undefined): boolean {
  if (!user) return false;
  if (user.email === ADMIN_EMAIL) return false;
  return String(user.accountType || '').trim().toLowerCase() === 'free';
}

// Accounts already granted, or that bought a plan once (they can never become eligible): no more reads.
const settled = new Set<string>();
const SETTLED_MAX = 50_000;

/**
 * Credits the free test minutes once. Returns true only when this call added them, so the caller
 * knows to read the balance again. Never throws: a failure here must not block the dashboard.
 */
export async function ensureFreeTestGrant(user: GrantUser | null | undefined): Promise<boolean> {
  if (!user?.id || settled.has(user.id)) return false;
  if (!isFreePlanAccount(user) || user.accountStatus === 'suspended') return false;
  const idempotencyKey = freeTestGrantKey(user.id);
  try {
    const prior = await prisma.minutesLedger.findFirst({
      where: { userId: user.id, OR: [{ reason: 'plan_purchase' }, { idempotencyKey }] },
      select: { id: true },
    });
    if (prior) {
      remember(user.id);
      return false;
    }
    const result = await MinutesService.credit({
      userId: user.id,
      deltaSeconds: FREE_TEST_SECONDS,
      reason: FREE_TEST_LEDGER_REASON,
      refType: 'free_test',
      note: `${FREE_TEST_SECONDS / 60} free test minutes (Run Test on desktop or test calls on a connected number)`,
      actorType: 'system',
      idempotencyKey,
    });
    remember(user.id);
    // An idempotent hit (a parallel request granted first) returns the existing row.
    return result.ledgerEntry.idempotencyKey === idempotencyKey && result.ledgerEntry.reason === FREE_TEST_LEDGER_REASON;
  } catch (err) {
    logger.warn('FreeTestMinutes: grant skipped', { userId: user.id, error: String(err) });
    return false;
  }
}

function remember(userId: string): void {
  if (settled.size >= SETTLED_MAX) settled.clear();
  settled.add(userId);
}

/** What the dashboard shows a free account: the 30 minutes and how many seconds are left. */
export function freeTestSummary(user: { email?: string | null; accountType?: string | null; minutesRemainingSeconds?: number | null; callingBalanceMinutes?: number | null } | null | undefined): { totalSeconds: number; secondsLeft: number } | null {
  if (!isFreePlanAccount(user)) return null;
  const left = Math.max(0, Math.floor(getCallableSecondsRemaining(user as any)));
  return { totalSeconds: FREE_TEST_SECONDS, secondsLeft: left };
}

/** Tests only. */
export function clearFreeTestCacheForTests(): void {
  settled.clear();
}
