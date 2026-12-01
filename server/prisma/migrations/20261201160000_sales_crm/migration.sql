-- Sales CRM for the admin console (feat/admin-crm, 2026-12-01).
-- Additive only: four new tables, their indexes and foreign keys; no existing table changes.
-- Rollback: DROP TABLE "crm_invoice_requests", "crm_appointments", "crm_activities", "crm_deals";

-- CreateTable
CREATE TABLE "crm_deals" (
    "id" TEXT NOT NULL,
    "stage" TEXT NOT NULL DEFAULT 'lead',
    "title" TEXT NOT NULL,
    "contact_name" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "company" TEXT,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "user_id" TEXT,
    "site_lead_id" TEXT,
    "owner_staff_id" TEXT,
    "value_inr" DOUBLE PRECISION,
    "plan_key" TEXT,
    "lost_reason" TEXT,
    "renewal_due_at" TIMESTAMP(3),
    "stage_changed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_staff_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_deals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "crm_activities" (
    "id" TEXT NOT NULL,
    "deal_id" TEXT NOT NULL,
    "staff_id" TEXT,
    "staff_email" TEXT,
    "type" TEXT NOT NULL,
    "body" TEXT,
    "from_stage" TEXT,
    "to_stage" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_activities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "crm_appointments" (
    "id" TEXT NOT NULL,
    "deal_id" TEXT NOT NULL,
    "staff_id" TEXT NOT NULL,
    "created_by_staff_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'follow_up',
    "due_at" TIMESTAMP(3) NOT NULL,
    "note" TEXT,
    "done_at" TIMESTAMP(3),
    "reminded_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_appointments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "crm_invoice_requests" (
    "id" TEXT NOT NULL,
    "deal_id" TEXT NOT NULL,
    "requested_by_staff_id" TEXT NOT NULL,
    "requested_by_email" TEXT NOT NULL,
    "plan_key" TEXT NOT NULL,
    "discount_percent" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "decided_by_staff_id" TEXT,
    "decided_by_email" TEXT,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "payment_link_id" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_invoice_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "crm_deals_user_id_key" ON "crm_deals"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "crm_deals_site_lead_id_key" ON "crm_deals"("site_lead_id");

-- CreateIndex
CREATE INDEX "crm_deals_stage_updated_at_idx" ON "crm_deals"("stage", "updated_at");

-- CreateIndex
CREATE INDEX "crm_deals_owner_staff_id_idx" ON "crm_deals"("owner_staff_id");

-- CreateIndex
CREATE INDEX "crm_deals_created_at_idx" ON "crm_deals"("created_at");

-- CreateIndex
CREATE INDEX "crm_activities_deal_id_created_at_idx" ON "crm_activities"("deal_id", "created_at");

-- CreateIndex
CREATE INDEX "crm_appointments_staff_id_due_at_idx" ON "crm_appointments"("staff_id", "due_at");

-- CreateIndex
CREATE INDEX "crm_appointments_due_at_idx" ON "crm_appointments"("due_at");

-- CreateIndex
CREATE INDEX "crm_appointments_deal_id_idx" ON "crm_appointments"("deal_id");

-- CreateIndex
CREATE UNIQUE INDEX "crm_invoice_requests_idempotency_key_key" ON "crm_invoice_requests"("idempotency_key");

-- CreateIndex
CREATE INDEX "crm_invoice_requests_status_created_at_idx" ON "crm_invoice_requests"("status", "created_at");

-- CreateIndex
CREATE INDEX "crm_invoice_requests_deal_id_idx" ON "crm_invoice_requests"("deal_id");

-- AddForeignKey
ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_activities" ADD CONSTRAINT "crm_activities_deal_id_fkey" FOREIGN KEY ("deal_id") REFERENCES "crm_deals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_appointments" ADD CONSTRAINT "crm_appointments_deal_id_fkey" FOREIGN KEY ("deal_id") REFERENCES "crm_deals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_invoice_requests" ADD CONSTRAINT "crm_invoice_requests_deal_id_fkey" FOREIGN KEY ("deal_id") REFERENCES "crm_deals"("id") ON DELETE CASCADE ON UPDATE CASCADE;
