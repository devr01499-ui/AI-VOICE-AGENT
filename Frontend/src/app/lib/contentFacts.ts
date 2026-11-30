/**
 * Plan facts used inside marketing text ({plans}, {lowestPlan}, ...). scripts/prerender-seo.js builds the
 * same values from lib/plans.ts, so the crawler HTML and the page always state the same prices.
 */
import { PUBLIC_PLANS, LOWEST_PLAN, PLAN_VALIDITY_DAYS, NUMBER_RELEASE_GRACE_DAYS, formatInr, effectiveRate } from "./plans";

const rates = PUBLIC_PLANS.map((p) => Number(effectiveRate(p)));

export const CONTENT_FACTS: Record<string, string> = {
  plans: PUBLIC_PLANS.map((p) => `${p.name} ${formatInr(p.price)} for ${p.minutes.toLocaleString("en-IN")} minutes`).join(", "),
  lowestPlan: `from ${formatInr(LOWEST_PLAN.price)} for ${LOWEST_PLAN.minutes.toLocaleString("en-IN")} minutes`,
  validity: String(PLAN_VALIDITY_DAYS),
  grace: String(NUMBER_RELEASE_GRACE_DAYS),
  perMinuteRange: `between ₹${Math.min(...rates).toFixed(2)} and ₹${Math.max(...rates).toFixed(2)}`,
};

export const fillContentFacts = (text: string) => text.replace(/\{(\w+)\}/g, (m, key) => CONTENT_FACTS[key] ?? m);

/** Rows of the plan table: plan, price, minutes, effective price per minute. */
export const PLAN_TABLE = {
  head: ["Plan", "Price", "Minutes", "Effective price per minute"],
  rows: PUBLIC_PLANS.map((p) => [p.name, formatInr(p.price), p.minutes.toLocaleString("en-IN"), `₹${effectiveRate(p)}`]),
};
