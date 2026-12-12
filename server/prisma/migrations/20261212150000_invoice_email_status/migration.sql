-- Invoices are emailed to the buyer after every payment (owner 2026-12-12). New nullable/defaulted
-- columns only: additive, no existing value changed.
-- Rollback: ALTER TABLE "invoices" DROP COLUMN "email_status", DROP COLUMN "emailed_at",
--           DROP COLUMN "email_error", DROP COLUMN "email_attempts", DROP COLUMN "email_last_attempt_at";

-- AlterTable
ALTER TABLE "invoices" ADD COLUMN     "email_attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "email_error" TEXT,
ADD COLUMN     "email_last_attempt_at" TIMESTAMP(3),
ADD COLUMN     "email_status" TEXT,
ADD COLUMN     "emailed_at" TIMESTAMP(3);

-- Existing invoices: proforma invoices already emailed keep that fact; every other existing invoice
-- is marked not_sent, so nobody gets an old invoice emailed unexpectedly (staff can resend it).
-- The same two steps run in scripts/deploy_schema_sync.js (COMPANION_DATA) for the Render build.
UPDATE "invoices" i SET "email_status" = 'sent', "emailed_at" = p."tax_invoice_emailed_at" FROM "proforma_invoices" p WHERE i."proforma_id" = p."id" AND p."tax_invoice_emailed_at" IS NOT NULL AND i."email_status" IS NULL;
UPDATE "invoices" SET "email_status" = 'not_sent' WHERE "email_status" IS NULL;
