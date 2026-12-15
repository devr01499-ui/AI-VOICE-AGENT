import { Lock } from "lucide-react";

/**
 * Shown where a feature needs an active paid plan (API keys, webhooks, MCP). The server decides
 * and enforces this (profile.hasPaidPlan, PAID_PLAN_REQUIRED); this notice only explains it.
 */
/**
 * `newTab`: used inside the agent editor, which covers the dashboard: switching the section behind
 * it would show nothing, and closing it would lose unsaved edits, so Billing opens in a new tab.
 */
export function PaidPlanNotice({ feature, testId, newTab }: { feature: string; testId?: string; newTab?: boolean }) {
  return (
    <div
      data-testid={testId || "paid-plan-notice"}
      className="flex flex-col sm:flex-row sm:items-center gap-3 p-4 rounded-xl border border-amber-500/40 bg-amber-500/10"
    >
      <Lock className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />
      <p className="text-xs text-[var(--nm-text)] leading-relaxed flex-1 min-w-0">
        <strong>{feature} need an active paid plan.</strong> They stay switched off until you buy a plan,
        and start working again as soon as you do.
      </p>
      {newTab ? (
        <a
          href="/dashboard/billing"
          target="_blank"
          rel="noopener"
          className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shrink-0 text-center"
        >
          See plans
        </a>
      ) : (
        <button
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent("navigate_section", { detail: "billing" }))}
          className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shrink-0"
        >
          See plans
        </button>
      )}
    </div>
  );
}
