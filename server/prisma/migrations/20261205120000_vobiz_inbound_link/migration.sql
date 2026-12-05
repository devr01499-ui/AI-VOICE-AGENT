-- Vobiz inbound link (buyer-journey audit 2026-12-05): when a number was attached to Claritiy's
-- inbound application at the carrier. Additive only, nullable, no default.
-- Rollback: ALTER TABLE "phone_numbers" DROP COLUMN "inbound_linked_at";

-- AlterTable
ALTER TABLE "phone_numbers" ADD COLUMN     "inbound_linked_at" TIMESTAMP(3);
