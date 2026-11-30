/**
 * "Re-analyse the last 30 days" (Reports). Owner decision 2026-11-27, applied strictly on the server:
 *  - only workspaces on an ACTIVE Enterprise plan (the owner's platform account is not limited);
 *  - at most 6 runs per calendar month (India time) per workspace;
 *  - a run re-queues the workspace's calls of the last 30 days (newest first, at most 1,000) for a
 *    fresh AI report; human-corrected reports are never touched; a call being analysed is skipped;
 *  - a run that finds no call does not count; a new run is refused while the previous one is busy.
 * The 6-run limit is a database guarantee: each counted run takes slot 1..6 of the month under a
 * unique key, so two requests at the same moment can never make a 7th run.
 * The per-call "Re-analyze" button is a separate feature and is not limited here.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { hasActivePaidPlan } from '../middleware/planValidation';
import { isPlatformAccount } from '../utils/kycStatus';

export const BULK_REANALYSIS_MONTHLY_LIMIT = 6;
export const BULK_REANALYSIS_DAYS = 30;
export const BULK_REANALYSIS_MAX_CALLS = 1000;
/** Owner-account runs are numbered from here (not counted against any limit). */
const OWNER_RUN_BASE = 100;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export type BulkReanalysisRefusal = 'PLAN_NOT_INCLUDED' | 'MONTHLY_LIMIT_REACHED' | 'RUN_IN_PROGRESS' | 'CONCURRENT_RUN';

export class BulkReanalysisError extends Error {
  constructor(public readonly code: BulkReanalysisRefusal, message: string) {
    super(message);
  }
}

const MESSAGES: Record<BulkReanalysisRefusal, string> = {
  PLAN_NOT_INCLUDED: 'Re-analysing the last 30 days is included in the Enterprise plan.',
  MONTHLY_LIMIT_REACHED: `You have used all ${BULK_REANALYSIS_MONTHLY_LIMIT} re-analysis runs for this month.`,
  RUN_IN_PROGRESS: 'The previous re-analysis is still running. Try again when it has finished.',
  CONCURRENT_RUN: 'Another re-analysis was started at the same moment. Refresh to see it.',
};

/** The calendar month in India time ("2026-11") and the moment the next one starts. */
export function istMonth(now: Date = new Date()): { key: string; resetsAt: Date } {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth();
  return { key: `${y}-${String(m + 1).padStart(2, '0')}`, resetsAt: new Date(Date.UTC(y, m + 1, 1) - IST_OFFSET_MS) };
}

/** Busy = the last run (within a day) still has report jobs waiting or running. */
async function runInProgress(workspaceId: string, now: Date): Promise<boolean> {
  const last = await prisma.reportReanalysisRun.findFirst({ where: { workspaceId }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
  if (!last || now.getTime() - last.createdAt.getTime() > 24 * 60 * 60 * 1000) return false;
  const busy = await prisma.analysisJob.count({
    where: { workspaceId, status: { in: ['pending', 'processing'] }, updatedAt: { gte: last.createdAt } },
  });
  return busy > 0;
}

export async function bulkReanalysisStatus(workspaceId: string, now: Date = new Date()) {
  const { key, resetsAt } = istMonth(now);
  const [owner, used, inProgress] = await Promise.all([
    prisma.user.findUnique({ where: { id: workspaceId }, select: { email: true, accountType: true, accountStatus: true, planExpiresAt: true } }),
    prisma.reportReanalysisRun.count({ where: { workspaceId, monthKey: key, runNumber: { lte: BULK_REANALYSIS_MONTHLY_LIMIT } } }),
    runInProgress(workspaceId, now),
  ]);
  const unlimited = isPlatformAccount(owner);
  const enterprise = Boolean(owner) && String(owner!.accountType || '').toLowerCase() === 'enterprise' && hasActivePaidPlan(owner!, now);
  const refusal: BulkReanalysisRefusal | null = !unlimited && !enterprise ? 'PLAN_NOT_INCLUDED'
    : !unlimited && used >= BULK_REANALYSIS_MONTHLY_LIMIT ? 'MONTHLY_LIMIT_REACHED'
      : inProgress ? 'RUN_IN_PROGRESS'
        : null;
  return {
    allowed: refusal === null,
    refusal,
    message: refusal ? MESSAGES[refusal] : null,
    unlimited,
    limit: BULK_REANALYSIS_MONTHLY_LIMIT,
    used: unlimited ? 0 : used,
    remaining: unlimited ? null : Math.max(0, BULK_REANALYSIS_MONTHLY_LIMIT - used),
    resetsAt: resetsAt.toISOString(),
    days: BULK_REANALYSIS_DAYS,
    maxCalls: BULK_REANALYSIS_MAX_CALLS,
  };
}

/**
 * Starts a run. Throws BulkReanalysisError when not allowed. Returns how many calls were queued;
 * 0 queued = nothing to do and the run is NOT counted (the transaction is rolled back).
 */
export async function startBulkReanalysis(workspaceId: string, actorUserId: string, now: Date = new Date()): Promise<{ queued: number; runNumber: number | null }> {
  const status = await bulkReanalysisStatus(workspaceId, now);
  if (!status.allowed) throw new BulkReanalysisError(status.refusal!, status.message!);
  const { key } = istMonth(now);

  class NothingToDo extends Error {}
  try {
    return await prisma.$transaction(async (tx) => {
      const runNumber = status.unlimited
        ? OWNER_RUN_BASE + 1 + await tx.reportReanalysisRun.count({ where: { workspaceId, monthKey: key, runNumber: { gt: OWNER_RUN_BASE } } })
        : 1 + await tx.reportReanalysisRun.count({ where: { workspaceId, monthKey: key, runNumber: { lte: BULK_REANALYSIS_MONTHLY_LIMIT } } });
      if (!status.unlimited && runNumber > BULK_REANALYSIS_MONTHLY_LIMIT) {
        throw new BulkReanalysisError('MONTHLY_LIMIT_REACHED', MESSAGES.MONTHLY_LIMIT_REACHED);
      }
      // Slot first: the unique key (workspace, month, runNumber) refuses a second claim of it.
      // The run and its jobs carry the SAME timestamp (now), so 'is the last run still busy' compares
      // like with like (the database clock of the transaction is slightly earlier than the app's).
      const run = await tx.reportReanalysisRun.create({ data: { workspaceId, actorUserId, monthKey: key, runNumber, callsQueued: 0, createdAt: now } });
      const queued = await tx.$executeRawUnsafe(
        `INSERT INTO "analysis_jobs" ("id", "call_id", "workspace_id", "agent_id", "status", "attempts", "max_attempts", "next_run_at", "created_at", "updated_at")
         SELECT gen_random_uuid(), c.id, c.user_id, c.agent_id, 'pending', 0, 5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, $4
         FROM "calls" c
         JOIN "call_results" r ON r.call_id = c.id
         WHERE c.user_id = $1
           AND c.created_at >= CURRENT_TIMESTAMP - make_interval(days => $2)
           AND r.review_status <> 'corrected'
           AND r.status <> 'pending'
         ORDER BY c.created_at DESC
         LIMIT $3
         ON CONFLICT ("call_id") DO UPDATE
         SET status = 'pending', attempts = 0, locked_at = NULL, locked_by = NULL, last_error = NULL, last_error_code = NULL,
             next_run_at = CURRENT_TIMESTAMP, updated_at = $4
         WHERE "analysis_jobs".status <> 'processing'
            OR "analysis_jobs".locked_at IS NULL
            OR "analysis_jobs".locked_at < NOW() - INTERVAL '15 minutes'`,
        workspaceId,
        BULK_REANALYSIS_DAYS,
        BULK_REANALYSIS_MAX_CALLS,
        now,
      );
      if (queued === 0) throw new NothingToDo();
      await tx.reportReanalysisRun.update({ where: { id: run.id }, data: { callsQueued: queued } });
      return { queued, runNumber: status.unlimited ? null : runNumber };
    });
  } catch (err) {
    if (err instanceof NothingToDo) return { queued: 0, runNumber: null };
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new BulkReanalysisError('CONCURRENT_RUN', MESSAGES.CONCURRENT_RUN);
    }
    throw err;
  }
}
