/**
 * Plan prices for staff actions and the one way staff create a Razorpay payment link.
 *
 * Moved out of routes/adminRoutes.ts unchanged (2026-12-01) so that the Plans & Links payment link
 * and the sales CRM's approved invoice request use the same server-priced, cap-checked, audited
 * path. Price and minutes always come from the plan; the discount is checked against the role cap
 * of the staff member who creates the link.
 */
import { prisma } from '../lib/prisma';
import { PLAN_CONFIG } from '../config/plans';
import { BillingService } from '../services/BillingService';
import { withAudit } from './audit';
import { validateDiscountCap } from './capEnforcement';
import type { StaffContext } from '../middleware/requireStaff';

function listRatePerMinute(accountType: string): number {
  const plans = Object.values(PLAN_CONFIG);
  const tier = plans.find((p) => p.accountType === accountType && p.minutes > 0);
  if (tier) return tier.price / tier.minutes;
  return Math.min(...plans.filter((p) => p.accountType !== 'trial' && p.minutes > 0).map((p) => p.price / p.minutes));
}

/** Discount (0-100, one decimal) of a price for some minutes against the tier's list rate. */
export function computedDiscountPercent(priceInr: number, minutes: number, accountType: string): number {
  const list = listRatePerMinute(accountType);
  if (!(list > 0) || !(minutes > 0)) return 0;
  const d = (1 - (priceInr / minutes) / list) * 100;
  return Math.max(0, Math.round(d * 10) / 10);
}

/** The plan a payment link or assignment may use for this customer, or null. */
export async function resolveSellablePlan(planKey: string, customerUserId: string) {
  const key = String(planKey || '').trim().toLowerCase();
  const builtIn = (PLAN_CONFIG as Record<string, typeof PLAN_CONFIG[string]>)[key];
  if (builtIn) {
    return { key, name: builtIn.name, priceInr: builtIn.price, minutes: builtIn.minutes, accountType: builtIn.accountType, validityDays: null as number | null, custom: false };
  }
  const row = await prisma.planCatalog.findUnique({ where: { key } });
  if (!row || !row.active || (row.customerUserId && row.customerUserId !== customerUserId)) return null;
  return { key, name: row.name, priceInr: row.priceInr, minutes: row.minutes, accountType: row.accountType, validityDays: row.validityDays, custom: true };
}

/** The price a plan link would charge after a discount (whole rupees, at least 1). */
export function discountedPrice(priceInr: number, discountPercent: number): number {
  return Math.max(1, Math.round(priceInr * (1 - discountPercent / 100)));
}

/** A refusal with the HTTP status and code the route answers with. */
export class PlanLinkError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export interface PlanLinkInput {
  staff: StaffContext;
  ip?: string;
  userAgent?: string;
  requestId?: string;
  customerUserId: string;
  planKey: string;
  discountPercent: number;
  expiresInDays: number;
  reason: string;
}

/**
 * Creates a real Razorpay payment link for one customer and one plan, and records it (audited).
 * When the link is paid, the Razorpay webhook (payment_link.paid) fulfils exactly this amount and
 * these minutes. Throws PlanLinkError for refusals; gateway errors carry their own status/code.
 */
export async function createPlanPaymentLink(input: PlanLinkInput) {
  const { customerUserId, discountPercent, expiresInDays, reason } = input;
  const customer = await prisma.user.findUnique({ where: { id: customerUserId }, select: { id: true, email: true, fullName: true, contactNumber: true, accountStatus: true } });
  if (!customer) throw new PlanLinkError(404, 'NOT_FOUND', 'Customer not found.');
  if (customer.accountStatus === 'suspended') {
    throw new PlanLinkError(409, 'ACCOUNT_SUSPENDED', 'This account is suspended. Restore it before sending a payment link.');
  }
  const plan = await resolveSellablePlan(input.planKey, customerUserId);
  if (!plan) throw new PlanLinkError(400, 'PLAN_UNKNOWN', 'Unknown or inactive plan, or a custom plan made for another customer.');

  const amountInr = discountedPrice(plan.priceInr, discountPercent);
  // The cap applies to the total discount against list price (a custom plan may already be discounted).
  const totalDiscount = computedDiscountPercent(amountInr, plan.minutes, plan.accountType);
  const discountErr = await validateDiscountCap(input.staff.role, Math.max(discountPercent, totalDiscount));
  if (discountErr) throw new PlanLinkError(403, 'OVER_DISCOUNT_CAP', discountErr);

  const expireBy = Math.floor(Date.now() / 1000) + expiresInDays * 86400;
  // Built per use, so a test (or a key rotation) that swaps the gateway client is honoured.
  const gatewayLink = await new BillingService().createPaymentLink({
    amountPaise: amountInr * 100,
    description: `Claritiy Voice ${plan.name} plan (${plan.minutes.toLocaleString('en-IN')} minutes)`.slice(0, 2048),
    customer: { name: customer.fullName || undefined, email: customer.email, contact: customer.contactNumber || undefined },
    notes: { userId: customer.id, purpose: 'plan_link', planKey: plan.key, minutes: String(plan.minutes) },
    expireBy,
  });

  const paymentLink = await withAudit(
    {
      staff: input.staff,
      ip: input.ip,
      userAgent: input.userAgent,
      requestId: input.requestId,
      action: 'payment_links:create',
      targetType: 'PaymentLink',
      targetId: gatewayLink.id,
      customerId: customer.id,
      reason,
    },
    async (tx) => {
      const link = await tx.paymentLink.create({
        data: {
          userId: customer.id,
          planKey: plan.key,
          customPlanId: plan.custom ? plan.key : null,
          amountInr,
          minutes: plan.minutes,
          status: 'created',
          razorpayLinkId: gatewayLink.id,
          shortUrl: gatewayLink.shortUrl || null,
          expiresAt: new Date(expireBy * 1000),
          createdByStaffId: input.staff.id,
        },
      });
      return { result: link, after: { razorpayLinkId: gatewayLink.id, planKey: plan.key, amountInr, minutes: plan.minutes, discountPercent, testMode: gatewayLink.mock } };
    }
  );
  return { link: paymentLink, testMode: gatewayLink.mock, plan };
}
