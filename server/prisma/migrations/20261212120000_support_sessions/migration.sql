-- Owner "open as customer" support view (2026-12-12). New table only: additive, no existing data touched.
-- Rollback: DROP TABLE "support_sessions";

-- CreateTable
CREATE TABLE "support_sessions" (
    "id" TEXT NOT NULL,
    "token_hash" TEXT,
    "link_code_hash" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "staff_id" TEXT NOT NULL,
    "staff_email" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "link_expires_at" TIMESTAMP(3) NOT NULL,
    "link_used_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),

    CONSTRAINT "support_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "support_sessions_token_hash_key" ON "support_sessions"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "support_sessions_link_code_hash_key" ON "support_sessions"("link_code_hash");

-- CreateIndex
CREATE INDEX "support_sessions_customer_id_idx" ON "support_sessions"("customer_id");

-- CreateIndex
CREATE INDEX "support_sessions_staff_id_idx" ON "support_sessions"("staff_id");
