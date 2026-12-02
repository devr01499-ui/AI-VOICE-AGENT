-- Sales CRM workspace (feat/admin-crm-workspace, 2026-12-02).
-- Additive only: six nullable columns on crm_deals, two indexes, one new table; nothing dropped.
-- Rollback: DROP TABLE "crm_digests"; DROP INDEX "crm_deals_last_activity_at_idx"; DROP INDEX "crm_deals_expected_close_at_idx";
--           ALTER TABLE "crm_deals" DROP COLUMN "expected_close_at", DROP COLUMN "lead_source", DROP COLUMN "rating",
--           DROP COLUMN "industry", DROP COLUMN "next_step", DROP COLUMN "last_activity_at";

-- AlterTable
ALTER TABLE "crm_deals" ADD COLUMN     "expected_close_at" TIMESTAMP(3),
ADD COLUMN     "industry" TEXT,
ADD COLUMN     "last_activity_at" TIMESTAMP(3),
ADD COLUMN     "lead_source" TEXT,
ADD COLUMN     "next_step" TEXT,
ADD COLUMN     "rating" TEXT;

-- CreateTable
CREATE TABLE "crm_digests" (
    "id" TEXT NOT NULL,
    "staff_id" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "outcome" TEXT NOT NULL DEFAULT 'sent',
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_digests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "crm_deals_last_activity_at_idx" ON "crm_deals"("last_activity_at");

-- CreateIndex
CREATE INDEX "crm_deals_expected_close_at_idx" ON "crm_deals"("expected_close_at");

-- CreateIndex
CREATE UNIQUE INDEX "crm_digests_staff_id_day_key" ON "crm_digests"("staff_id", "day");

-- Backfill: the last staff action already on each card's timeline (system entries do not count).
UPDATE "crm_deals" d SET "last_activity_at" = a.last_at
FROM (SELECT "deal_id", MAX("created_at") AS last_at FROM "crm_activities" WHERE "staff_id" IS NOT NULL GROUP BY "deal_id") a
WHERE a."deal_id" = d."id";

-- Backfill: website leads keep their origin as the lead source.
UPDATE "crm_deals" SET "lead_source" = 'website' WHERE "source" = 'website_lead' AND "lead_source" IS NULL;
