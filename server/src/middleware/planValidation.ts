import { Response, NextFunction } from 'express';
import { AuthenticatedRequest } from './auth';
import { prisma } from '../lib/prisma';
import { ADMIN_EMAIL } from '../config/constants';
import { ensureFreeTestGrant, isFreePlanAccount } from '../services/FreeTestMinutesService';

/**
 * The account whose plan, minutes and status decide (resale sweep 2026-12-03). For a team member
 * that is the WORKSPACE OWNER, not the member: these gates used `req.user` (always the signed-in
 * person), so a suspended or restricted workspace stayed usable by its members, and members of a
 * paying workspace were judged by their own free account. The owner is read only when the
 * requester is not the owner, so an owner's own requests cost no extra query.
 */
async function workspaceOwnerOf(req: AuthenticatedRequest, workspaceId: string) {
  if (req.user && req.user.id === workspaceId) return req.user;
  return prisma.user.findUnique({ where: { id: workspaceId } });
}

/**
 * Account types that come from a paid purchase (plans.ts: trial ₹1, starter, startup=developer,
 * growth=professional, enterprise; growth/scale are legacy names). "trial" and "starter" were
 * missing, so paying Starter customers were treated as free (e.g. capped at 2 agents).
 */
export const PAID_ACCOUNT_TYPES = [
  'trial',
  'starter',
  'developer',
  'professional',
  'enterprise',
  'growth',
  'scale',
  'admin',
];

/**
 * Calculates the user's effective remaining calling duration in seconds.
 * Primary source of truth: minutesRemainingSeconds. Fallback: callingBalanceMinutes * 60.
 */
export function getEffectiveRemainingSeconds(user: {
  minutesRemainingSeconds?: number | null;
  callingBalanceMinutes?: number | null;
}): number {
  if (!user) return 0;
  if (typeof user.minutesRemainingSeconds === 'number' && user.minutesRemainingSeconds > 0) {
    return user.minutesRemainingSeconds;
  }
  if (typeof user.callingBalanceMinutes === 'number' && user.callingBalanceMinutes > 0) {
    return user.callingBalanceMinutes * 60;
  }
  return 0;
}

/**
 * Evaluates whether a user account holds active entitlement (paid tier, remaining minutes, or admin).
 */
export function isUserEntitled(user: {
  accountType?: string | null;
  email?: string | null;
  callingBalanceMinutes?: number | null;
  minutesRemainingSeconds?: number | null;
  accountStatus?: string | null;
}): boolean {
  if (!user) return false;
  if (user.accountStatus === 'suspended') return false;
  if (user.email === ADMIN_EMAIL || user.accountType?.toLowerCase() === 'admin') return true;

  const type = user.accountType?.toLowerCase() || '';
  if (ENTITLED_WITHOUT_MINUTES_TYPES.includes(type)) {
    return true;
  }

  // Minute-pack plans (trial, starter) and free accounts need minutes left.
  return getEffectiveRemainingSeconds(user) > 0;
}

/**
 * Tiers this gate has always treated as entitled without checking minutes (unchanged). Trial and
 * Starter are minute packs: they count as PAID plans (PAID_ACCOUNT_TYPES) but stop at 0 minutes.
 */
const ENTITLED_WITHOUT_MINUTES_TYPES = ['developer', 'professional', 'enterprise', 'growth', 'scale', 'admin'];

/**
 * True only for an account that bought a plan (or an admin) and is not suspended. Unlike
 * isUserEntitled, leftover free minutes do NOT count: phone numbers cost real carrier money.
 */
export function hasActivePaidPlan(user: { accountType?: string | null; email?: string | null; accountStatus?: string | null; planExpiresAt?: Date | null }, now: Date = new Date()): boolean {
  if (!user || user.accountStatus === 'suspended') return false;
  if (user.email === ADMIN_EMAIL) return true;
  // A plan past its 30-day validity is no longer active (plans bought earlier have no end date).
  if (user.planExpiresAt && user.planExpiresAt.getTime() <= now.getTime()) return false;
  const type = user.accountType?.toLowerCase() || '';
  return type !== 'free' && PAID_ACCOUNT_TYPES.includes(type);
}

/** Phone numbers (claim, purchase, carrier purchase): active PAID plan required. */
export async function requirePaidPlan(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.effectiveWorkspaceId || req.userId || req.user?.id;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized: Missing user authentication context' });
      return;
    }
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { accountType: true, email: true, accountStatus: true, planExpiresAt: true } });
    if (!user) {
      res.status(401).json({ success: false, error: 'User not found' });
      return;
    }
    if (!hasActivePaidPlan(user)) {
      res.status(403).json({
        success: false,
        code: 'PAID_PLAN_REQUIRED',
        error: 'A phone number needs an active paid plan. Please buy a plan first.',
      });
      return;
    }
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Integrations (owner decision 2026-12-15): API keys, the agent webhooks (n8n, Zapier, Make, any URL)
 * and MCP servers work only while the account has an active paid plan (same test as phone numbers:
 * hasActivePaidPlan). Leftover free minutes do not count.
 */
export const INTEGRATIONS_PAID_PLAN_MESSAGE =
  'API keys, webhooks and MCP connections need an active paid plan. Please buy a plan to use them.';

/** Route gate: an active paid plan on the workspace (owner's account) is required. */
export async function requirePaidPlanForIntegrations(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.effectiveWorkspaceId || req.userId || req.user?.id;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized: Missing user authentication context' });
      return;
    }
    if (!(await ownerHasActivePaidPlan(userId, { fresh: true }))) {
      res.status(403).json({ success: false, code: 'PAID_PLAN_REQUIRED', error: INTEGRATIONS_PAID_PLAN_MESSAGE });
      return;
    }
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Runtime check for integrations that fire often (a webhook per transcript turn, MCP per call).
 * Cached 30 s per account; `fresh` skips the cache. Unknown account → false (fail closed).
 */
const paidPlanCache = new Map<string, { at: number; paid: boolean }>();
const PAID_PLAN_CACHE_MS = 30_000;

export async function ownerHasActivePaidPlan(userId: string, opts: { fresh?: boolean } = {}): Promise<boolean> {
  if (!userId) return false;
  const hit = paidPlanCache.get(userId);
  if (!opts.fresh && hit && Date.now() - hit.at < PAID_PLAN_CACHE_MS) return hit.paid;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { accountType: true, email: true, accountStatus: true, planExpiresAt: true },
  });
  const paid = !!user && hasActivePaidPlan(user);
  paidPlanCache.set(userId, { at: Date.now(), paid });
  if (paidPlanCache.size > 5000) paidPlanCache.delete(paidPlanCache.keys().next().value as string);
  return paid;
}

/** Tests only. */
export function clearPaidPlanCacheForTests(): void {
  paidPlanCache.clear();
}

/**
 * Enforces that an authenticated user possesses an active paid plan or trial credits
 * before initiating metered or provider-cost operations (such as KYC verification or number provisioning).
 */
export async function requireActivePlan(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const userId = req.effectiveWorkspaceId || req.userId || req.user?.id;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized: Missing user authentication context' });
      return;
    }

    const user = await workspaceOwnerOf(req, userId);
    if (!user) {
      res.status(401).json({ success: false, error: 'User not found' });
      return;
    }

    // The free test minutes (FreeTestMinutesService) are for trying agents only: an account on the
    // free plan needs a bought plan here, as the message says (KYC checks cost money per check).
    if (!isUserEntitled(user) || isFreePlanAccount(user)) {
      res.status(403).json({
        success: false,
        code: 'ACTIVE_PLAN_REQUIRED',
        error: 'Active plan required: Please upgrade to continue. You must purchase a Trial Plan or Subscription to proceed with KYC compliance or number management.',
      });
      return;
    }

    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Enforces that a user has positive calling balance remaining before placing an outbound call.
 */
export async function requireCallingMinutes(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const userId = req.effectiveWorkspaceId || req.userId || req.user?.id;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized: Missing user authentication context' });
      return;
    }

    let user = await workspaceOwnerOf(req, userId);
    if (!user) {
      res.status(401).json({ success: false, error: 'User not found' });
      return;
    }
    // A free account gets its free test minutes once, then reads its balance again.
    if (await ensureFreeTestGrant(user)) user = (await prisma.user.findUnique({ where: { id: user.id } })) || user;

    if (user.accountStatus === 'suspended') {
      res.status(403).json({ success: false, code: 'ACCOUNT_SUSPENDED', error: `Account suspended: ${user.suspendedReason || 'Administrative hold'}` });
      return;
    }

    if (user.accountStatus === 'restricted') {
      res.status(403).json({ success: false, code: 'ACCOUNT_RESTRICTED', error: 'Account restricted: Outbound calls are temporarily disabled.' });
      return;
    }

    const isAdmin = user.accountType === 'admin' || user.email === ADMIN_EMAIL;
    const remainingSeconds = getEffectiveRemainingSeconds(user);

    if (!isAdmin && remainingSeconds <= 0 && isFreePlanAccount(user)) {
      res.status(402).json({ success: false, code: 'FREE_TEST_MINUTES_USED', error: FREE_TEST_USED_MESSAGE });
      return;
    }

    if (!isAdmin && remainingSeconds <= 0) {
      res.status(402).json({
        success: false,
        code: 'INSUFFICIENT_CALLING_MINUTES',
        error: 'Insufficient calling minutes remaining. You have 0 minutes left. Please purchase a plan or top-up your balance.',
      });
      return;
    }

    next();
  } catch (err) {
    next(err);
  }
}

/** Shown when a free account has used its free test minutes (desktop Run Test and calls share them). */
export const FREE_TEST_USED_MESSAGE =
  'Your 30 free test minutes are used up. Buy a plan to keep testing and calling.';

/**
 * Connecting a phone number from the customer's own carrier account: an active paid plan, OR an
 * account on the free plan that still has free test minutes (owner request 2026-12-19: test calls on
 * a connected number during the free test). Numbers Claritiy rents keep requirePaidPlan.
 */
export async function requirePaidPlanOrFreeTest(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.effectiveWorkspaceId || req.userId || req.user?.id;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized: Missing user authentication context' });
      return;
    }
    let user = await workspaceOwnerOf(req, userId);
    if (!user) {
      res.status(401).json({ success: false, error: 'User not found' });
      return;
    }
    if (hasActivePaidPlan(user)) return next();
    if (isFreePlanAccount(user) && user.accountStatus !== 'suspended') {
      if (await ensureFreeTestGrant(user)) user = (await prisma.user.findUnique({ where: { id: user.id } })) || user;
      if (getEffectiveRemainingSeconds(user) > 0) return next();
      res.status(403).json({ success: false, code: 'FREE_TEST_MINUTES_USED', error: FREE_TEST_USED_MESSAGE });
      return;
    }
    res.status(403).json({
      success: false,
      code: 'PAID_PLAN_REQUIRED',
      error: 'A phone number needs an active paid plan. Please buy a plan first.',
    });
  } catch (err) {
    next(err);
  }
}

/** Batch calling: an active paid plan. The free test minutes are for single test calls only. */
export const BATCH_PAID_PLAN_MESSAGE =
  'Batch calling needs an active paid plan. Your free test minutes are for single test calls. Please buy a plan to run campaigns.';

export async function requirePaidPlanForBatch(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.effectiveWorkspaceId || req.userId || req.user?.id;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized: Missing user authentication context' });
      return;
    }
    const user = await workspaceOwnerOf(req, userId);
    if (!user) {
      res.status(401).json({ success: false, error: 'User not found' });
      return;
    }
    if (!hasActivePaidPlan(user)) {
      res.status(403).json({ success: false, code: 'PAID_PLAN_REQUIRED', error: BATCH_PAID_PLAN_MESSAGE });
      return;
    }
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Enforces agent creation quotas for free-tier users.
 * Free users are capped at 2 agents max. Paid and admin tiers have higher / unlimited quotas.
 */
export async function requireAgentQuota(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const userId = req.effectiveWorkspaceId || req.userId || req.user?.id;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized: Missing user authentication context' });
      return;
    }

    const user = await workspaceOwnerOf(req, userId);
    if (!user) {
      res.status(401).json({ success: false, error: 'User not found' });
      return;
    }

    const isAdmin = user.accountType === 'admin' || user.email === ADMIN_EMAIL;
    if (isAdmin) {
      return next();
    }

    const isPaid = PAID_ACCOUNT_TYPES.includes(user.accountType?.toLowerCase() || '') && user.accountType?.toLowerCase() !== 'free';
    if (isPaid) {
      return next();
    }

    // Free account limits: max 2 agents
    const FREE_AGENT_LIMIT = 2;
    const agentCount = await prisma.agent.count({
      where: {
        userId: userId,
        status: { not: 'archived' },
      },
    });

    if (agentCount >= FREE_AGENT_LIMIT) {
      res.status(403).json({
        success: false,
        code: 'AGENT_QUOTA_EXCEEDED',
        error: `Free tier limit reached: Free accounts may create up to ${FREE_AGENT_LIMIT} agents. Please upgrade your plan to create more agents.`,
      });
      return;
    }

    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Enforces that generative AI or vectorization features (e.g., Knowledge Base upload/scrape,
 * conversational builder, prompt optimizer) require either an active paid subscription,
 * positive calling balance, or a configured Gemini API key (BYOK).
 */
export async function requireActivePlanOrBYOK(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const userId = req.effectiveWorkspaceId || req.userId || req.user?.id;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized: Missing user authentication context' });
      return;
    }

    const user = await workspaceOwnerOf(req, userId);
    if (!user) {
      res.status(401).json({ success: false, error: 'User not found' });
      return;
    }

    const isAdmin = user.accountType === 'admin' || user.email === ADMIN_EMAIL;
    if (isAdmin) {
      return next();
    }

    // Only a key SAVED in the account counts (Settings → billing config). A key sent in the request
    // header or body is never trusted here: the gated features do not use it, so accepting it would
    // let any free account bypass the plan check and spend the platform's AI quota.
    const hasByokKey = Boolean(typeof user.geminiApiKey === 'string' && user.geminiApiKey.trim());

    const entitled = isUserEntitled(user);

    if (!entitled && !hasByokKey) {
      res.status(403).json({
        success: false,
        code: 'PLAN_OR_KEY_REQUIRED',
        error: 'This feature requires an active subscription or your own Gemini API key (BYOK). Please upgrade your plan or configure your API key in Settings.',
      });
      return;
    }

    next();
  } catch (err) {
    next(err);
  }
}

