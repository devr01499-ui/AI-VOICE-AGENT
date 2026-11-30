-- Gemini usage metering (feat/gemini-usage-metering 2026-12-01): every Gemini request, embedding batch
-- and voice session is recorded per account and per feature for the admin console.
-- Additive: a new table only. Rollback: DROP TABLE "gemini_usage_events";
CREATE TABLE "gemini_usage_events" (
    "id" TEXT NOT NULL,
    "user_id" TEXT,
    "source" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "key_owner" TEXT NOT NULL DEFAULT 'platform',
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "audio_input_tokens" INTEGER NOT NULL DEFAULT 0,
    "audio_output_tokens" INTEGER NOT NULL DEFAULT 0,
    "total_tokens" INTEGER NOT NULL DEFAULT 0,
    "requests" INTEGER NOT NULL DEFAULT 1,
    "estimated" BOOLEAN NOT NULL DEFAULT false,
    "ref_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "gemini_usage_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "gemini_usage_events_created_at_idx" ON "gemini_usage_events"("created_at");
CREATE INDEX "gemini_usage_events_user_id_created_at_idx" ON "gemini_usage_events"("user_id", "created_at");
CREATE INDEX "gemini_usage_events_source_created_at_idx" ON "gemini_usage_events"("source", "created_at");
