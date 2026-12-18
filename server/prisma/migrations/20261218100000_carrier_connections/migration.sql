-- Bring your own carrier (owner 2026-12-18, docs/BYOC_VOBIZ_ARCHITECTURE.md): a customer's own
-- carrier account connected to Claritiy, and the source of each phone number. Additive only:
-- a new table, two nullable/defaulted columns, indexes and a foreign key. Existing rows become
-- source = 'managed' (exactly what they are today).
-- Rollback: ALTER TABLE "phone_numbers" DROP CONSTRAINT "phone_numbers_connection_id_fkey";
--           DROP INDEX "phone_numbers_connection_id_idx";
--           ALTER TABLE "phone_numbers" DROP COLUMN "connection_id", DROP COLUMN "source";
--           DROP TABLE "carrier_connections";

-- AlterTable
ALTER TABLE "phone_numbers" ADD COLUMN "connection_id" TEXT,
ADD COLUMN "source" TEXT NOT NULL DEFAULT 'managed';

-- CreateTable
CREATE TABLE "carrier_connections" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "auth_id" TEXT NOT NULL,
    "auth_token_enc" TEXT NOT NULL,
    "token_last4" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending_validation',
    "application_id" TEXT,
    "last_health_at" TIMESTAMP(3),
    "last_health_error" TEXT,
    "last_balance" DOUBLE PRECISION,
    "balance_currency" TEXT,
    "low_balance_at" TIMESTAMP(3),
    "connected_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "carrier_connections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "carrier_connections_status_idx" ON "carrier_connections"("status");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_connections_user_id_provider_key" ON "carrier_connections"("user_id", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_connections_provider_auth_id_key" ON "carrier_connections"("provider", "auth_id");

-- CreateIndex
CREATE INDEX "phone_numbers_connection_id_idx" ON "phone_numbers"("connection_id");

-- AddForeignKey
ALTER TABLE "phone_numbers" ADD CONSTRAINT "phone_numbers_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "carrier_connections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_connections" ADD CONSTRAINT "carrier_connections_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
