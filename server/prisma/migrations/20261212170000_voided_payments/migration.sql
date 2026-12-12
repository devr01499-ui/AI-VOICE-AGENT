-- Test data cleanup (owner 2026-12-12): payments deleted as test/trial data are remembered so a
-- webhook retry or the reconcile job never records them again. New table only: additive.
-- Rollback: DROP TABLE "voided_payments";

-- CreateTable
CREATE TABLE "voided_payments" (
    "id" TEXT NOT NULL,
    "payment_id" TEXT,
    "order_id" TEXT,
    "user_id" TEXT,
    "amount_inr" DOUBLE PRECISION,
    "plan_name" TEXT,
    "reason" TEXT NOT NULL,
    "staff_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voided_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "voided_payments_payment_id_key" ON "voided_payments"("payment_id");

-- CreateIndex
CREATE INDEX "voided_payments_order_id_idx" ON "voided_payments"("order_id");
