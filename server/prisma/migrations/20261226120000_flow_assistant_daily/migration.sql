-- The flow builder's AI assistant: daily message count per account (owner 2026-12-26: 25 a day, IST
-- day) and the measured answer times behind the "usually about N s" estimate. Additive only.
-- Rollback: DROP TABLE "flow_assistant_daily"; (only counters; nothing else depends on it).

-- CreateTable
CREATE TABLE "flow_assistant_daily" (
    "user_id" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "messages" INTEGER NOT NULL DEFAULT 0,
    "answered" INTEGER NOT NULL DEFAULT 0,
    "answer_ms" INTEGER NOT NULL DEFAULT 0,
    "model_ms" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "flow_assistant_daily_pkey" PRIMARY KEY ("user_id","day")
);

-- CreateIndex
CREATE INDEX "flow_assistant_daily_day_idx" ON "flow_assistant_daily"("day");

-- AddForeignKey
ALTER TABLE "flow_assistant_daily" ADD CONSTRAINT "flow_assistant_daily_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
