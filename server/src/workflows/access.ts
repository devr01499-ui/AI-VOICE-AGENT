import { ADMIN_EMAIL } from '../config/constants';
import { hasActivePaidPlan } from '../middleware/planValidation';

/**
 * Who may use the conversational flow builder's extras (owner decisions 2026-12-24):
 *  - "After the call" follow-ups: Growth plan and above (accountType professional = Growth).
 *  - AI assistant chat that edits the flow: Enterprise only.
 * Admins may use both for support and demos. A suspended account or a lapsed plan gets neither.
 * Decided here only, on the server; the browser shows what the server says.
 */

export type PlanUser = { accountType?: string | null; email?: string | null; accountStatus?: string | null; planExpiresAt?: Date | null } | null;

const FOLLOW_UP_TYPES = ['professional', 'growth', 'enterprise', 'scale'];
const ASSISTANT_TYPES = ['enterprise', 'scale'];

/** Most agents per account whose follow-ups can be switched on at the same time. */
export const MAX_ACTIVE_FOLLOW_UPS = 5;

export const FOLLOW_UPS_PLAN_MESSAGE = 'Follow-ups after the call are part of the Growth plan and above. Upgrade to use them.';
export const ASSISTANT_PLAN_MESSAGE = 'The AI assistant is part of the Enterprise plan. Upgrade to Enterprise to use it.';

function allowedFor(types: string[], user: PlanUser, now: Date): boolean {
  if (!user || user.accountStatus === 'suspended') return false;
  const type = String(user.accountType || '').toLowerCase();
  if (user.email === ADMIN_EMAIL || type === 'admin') return true;
  return types.includes(type) && hasActivePaidPlan(user, now);
}

export function followUpsPlanAllowed(user: PlanUser, now: Date = new Date()): boolean {
  return allowedFor(FOLLOW_UP_TYPES, user, now);
}

/** Admin accounts (support and demos): not held to the assistant's daily limit. */
export function isAdminAccount(user: PlanUser): boolean {
  return Boolean(user && (user.email === ADMIN_EMAIL || String(user.accountType || '').toLowerCase() === 'admin'));
}

export function assistantPlanAllowed(user: PlanUser, now: Date = new Date()): boolean {
  return allowedFor(ASSISTANT_TYPES, user, now);
}
