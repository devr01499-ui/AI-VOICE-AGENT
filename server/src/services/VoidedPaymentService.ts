/**
 * Payments the owner deleted as test/trial data (docs/TEST_DATA_CLEANUP.md). Every place that can
 * record a Razorpay payment asks here first, so a late webhook retry or the reconcile job never
 * brings a deleted payment (or its minutes) back.
 */
import { prisma } from '../lib/prisma';

export async function isVoidedPayment(ids: { paymentId?: string | null; orderId?: string | null }): Promise<boolean> {
  const or = [
    ...(ids.paymentId ? [{ paymentId: ids.paymentId }] : []),
    ...(ids.orderId ? [{ orderId: ids.orderId }] : []),
  ];
  if (!or.length) return false;
  return Boolean(await prisma.voidedPayment.findFirst({ where: { OR: or }, select: { id: true } }));
}
