/**
 * Centralized Plan Configuration — Single Source of Truth for Plan Pricing & Minute Allotment
 */

export interface KbPlanLimits {
  maxDocuments: number;
  maxStorageMb: number;
  maxFileSizeMb: number;
  maxChunksPerWorkspace: number;
  maxKbAttachedPerAgent: number;
}

export interface CalendarPlanLimits {
  maxCalendarsPerWorkspace: number;
  maxBookingsPerMonth: number;
  apiCallsPerMinute: number;
}

export interface PlanDetails {
  name: string;
  price: number; // Price in INR (₹)
  minutes: number;
  /** Calls this plan may have live at the same time (server-enforced; see getPlanConcurrency). */
  maxConcurrentCalls: number;
  accountType: string;
  kbLimits: KbPlanLimits;
  calendarLimits: CalendarPlanLimits;
  /** False = the plan cannot be bought right now (set from the admin panel). Missing = true. */
  purchasable?: boolean;
}

/**
 * Plan validity (owner decision 2026-11-19): a plan ends 30 days after purchase or when its minutes
 * run out, whichever comes first. Unused minutes lapse at the end. The phone number is released
 * NUMBER_RELEASE_GRACE_DAYS after the plan ends unless a new plan is bought, so Claritiy never keeps
 * paying the carrier for a number nobody uses.
 */
export const PLAN_VALIDITY_DAYS = 30;

/**
 * Plans shown on the public website (Frontend/src/app/lib/plans.ts PUBLIC_PLANS). The website assistant
 * quotes only these; trial and starter exist for special cases and are not advertised.
 * test:site-chat checks this list against the website file.
 */
export const WEBSITE_PLAN_KEYS: readonly string[] = ['startup', 'growth', 'enterprise'];
export const NUMBER_RELEASE_GRACE_DAYS = 5;

/**
 * Free test minutes (owner request 2026-12-19): an account on the free plan gets 30 minutes once, for
 * Run Test on the desktop and test calls on a number it connects itself. Granted by
 * FreeTestMinutesService; after that a plan is needed.
 */
export const FREE_TEST_SECONDS = 30 * 60;

export const PLAN_CONFIG: Record<string, PlanDetails> = {
  trial: {
    maxConcurrentCalls: 1,
    name: 'Trial',
    price: 1,
    minutes: 20,
    accountType: 'trial',
    kbLimits: {
      maxDocuments: 2,
      maxStorageMb: 5,
      maxFileSizeMb: 2,
      maxChunksPerWorkspace: 200,
      maxKbAttachedPerAgent: 1,
    },
    calendarLimits: {
      maxCalendarsPerWorkspace: 1,
      maxBookingsPerMonth: 20,
      apiCallsPerMinute: 15,
    },
  },
  starter: {
    maxConcurrentCalls: 1,
    name: 'Starter',
    price: 800,
    minutes: 500,
    accountType: 'starter',
    kbLimits: {
      maxDocuments: 10,
      maxStorageMb: 25,
      maxFileSizeMb: 10,
      maxChunksPerWorkspace: 1500,
      maxKbAttachedPerAgent: 3,
    },
    calendarLimits: {
      maxCalendarsPerWorkspace: 1,
      maxBookingsPerMonth: 100,
      apiCallsPerMinute: 30,
    },
  },
  startup: {
    maxConcurrentCalls: 1, // owner decision 2026-11-26: one call at a time per customer (raise per plan in Admin > Control Panel)
    name: 'Startup',
    price: 3799,
    minutes: 750,
    accountType: 'developer',
    kbLimits: {
      maxDocuments: 25,
      maxStorageMb: 100,
      maxFileSizeMb: 25,
      maxChunksPerWorkspace: 5000,
      maxKbAttachedPerAgent: 5,
    },
    calendarLimits: {
      maxCalendarsPerWorkspace: 3,
      maxBookingsPerMonth: 500,
      apiCallsPerMinute: 60,
    },
  },
  growth: {
    maxConcurrentCalls: 1, // owner decision 2026-11-26 (see Startup)
    name: 'Growth',
    price: 10799,
    minutes: 2865,
    accountType: 'professional',
    kbLimits: {
      maxDocuments: 100,
      maxStorageMb: 500,
      maxFileSizeMb: 50,
      maxChunksPerWorkspace: 20000,
      maxKbAttachedPerAgent: 15,
    },
    calendarLimits: {
      maxCalendarsPerWorkspace: 5,
      maxBookingsPerMonth: 2500,
      apiCallsPerMinute: 120,
    },
  },
  enterprise: {
    maxConcurrentCalls: 1, // owner decision 2026-11-26 (see Startup)
    name: 'Enterprise',
    price: 30799,
    minutes: 10000,
    accountType: 'enterprise',
    kbLimits: {
      maxDocuments: 1000,
      maxStorageMb: 5000,
      maxFileSizeMb: 100,
      maxChunksPerWorkspace: 200000,
      maxKbAttachedPerAgent: 50,
    },
    calendarLimits: {
      maxCalendarsPerWorkspace: 20,
      maxBookingsPerMonth: 10000,
      apiCallsPerMinute: 300,
    },
  },
  // TEMPORARY (owner 2026-12-06): a client test today. Rs 1,000 for 100 minutes with every premium
  // (Enterprise) feature and limit. Shown only in the dashboard Billing page, never on the website.
  // Remove after the test (this entry + DASHBOARD_TEST_PLAN in Frontend/src/app/lib/plans.ts), or
  // switch "can be bought" off for "test" in Admin > Control Panel to hide it at once.
  test: {
    maxConcurrentCalls: 1, // same as every plan (owner decision 2026-11-26)
    name: 'Test',
    price: 1000,
    minutes: 100,
    accountType: 'enterprise',
    kbLimits: {
      maxDocuments: 1000,
      maxStorageMb: 5000,
      maxFileSizeMb: 100,
      maxChunksPerWorkspace: 200000,
      maxKbAttachedPerAgent: 50,
    },
    calendarLimits: {
      maxCalendarsPerWorkspace: 20,
      maxBookingsPerMonth: 10000,
      apiCallsPerMinute: 300,
    },
  },
};

/**
 * The price list as written in this file. PLAN_CONFIG above is the LIVE list: the owner can change
 * price, minutes, limits and "can be bought" from the admin panel (PlatformConfigService applies
 * those overrides to PLAN_CONFIG in place, so every reader below sees them). "Reset" in the panel
 * goes back to these values.
 */
export const DEFAULT_PLAN_CONFIG: Readonly<Record<string, Readonly<PlanDetails>>> = Object.freeze(
  Object.fromEntries(Object.entries(PLAN_CONFIG).map(([k, v]) => [k, Object.freeze(JSON.parse(JSON.stringify(v)) as PlanDetails)]))
);

export function getCalendarPlanLimits(planNameOrAccountType?: string | null): CalendarPlanLimits {
  if (!planNameOrAccountType) return PLAN_CONFIG.trial.calendarLimits;
  const key = planNameOrAccountType.trim().toLowerCase();
  if (PLAN_CONFIG[key]) return PLAN_CONFIG[key].calendarLimits;
  const match = Object.values(PLAN_CONFIG).find(p => p.accountType.toLowerCase() === key);
  return match ? match.calendarLimits : PLAN_CONFIG.trial.calendarLimits;
}

export function getPlanConfig(planName: string): PlanDetails | null {
  if (!planName || typeof planName !== 'string') return null;
  const key = planName.trim().toLowerCase();
  return PLAN_CONFIG[key] || null;
}

export function getKbPlanLimits(planNameOrAccountType?: string | null): KbPlanLimits {
  if (!planNameOrAccountType) return PLAN_CONFIG.trial.kbLimits;
  const key = planNameOrAccountType.trim().toLowerCase();
  if (PLAN_CONFIG[key]) return PLAN_CONFIG[key].kbLimits;
  // Match by accountType
  const match = Object.values(PLAN_CONFIG).find(p => p.accountType.toLowerCase() === key);
  return match?.kbLimits || PLAN_CONFIG.trial.kbLimits;
}

/**
 * Concurrent-call limit for an account (audit #6). The plan decides it; a customer may only LOWER it
 * (users.max_concurrent_calls acts as a soft cap below the plan limit). Platform admins are not capped
 * here (the global telephony cap still applies). Accounts without a plan get 1.
 */
export function getPlanConcurrency(accountType?: string | null, userSoftLimit?: number | null): number {
  const key = String(accountType || '').trim().toLowerCase();
  if (key === 'admin') return Number.MAX_SAFE_INTEGER;
  const plan = PLAN_CONFIG[key] || Object.values(PLAN_CONFIG).find((p) => p.accountType.toLowerCase() === key);
  const planLimit = plan ? plan.maxConcurrentCalls : 1;
  if (typeof userSoftLimit === 'number' && Number.isFinite(userSoftLimit) && userSoftLimit >= 1) {
    return Math.min(planLimit, Math.floor(userSoftLimit));
  }
  return planLimit;
}
