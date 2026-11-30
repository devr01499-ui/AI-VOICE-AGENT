-- Website chatbot (feat/website-chatbot 2026-12-01): daily caps/counters and consented leads.
-- Additive: two new tables. Rollback: DROP TABLE "site_chat_leads"; DROP TABLE "site_chat_daily";
CREATE TABLE "site_chat_daily" (
    "day" TEXT NOT NULL,
    "text_messages" INTEGER NOT NULL DEFAULT 0,
    "voice_sessions" INTEGER NOT NULL DEFAULT 0,
    "voice_seconds" INTEGER NOT NULL DEFAULT 0,
    "leads" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "site_chat_daily_pkey" PRIMARY KEY ("day")
);
CREATE TABLE "site_chat_leads" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "company" TEXT,
    "message" TEXT,
    "channel" TEXT NOT NULL DEFAULT 'chat',
    "conversation_id" TEXT,
    "consent_text" TEXT NOT NULL,
    "consent_version" TEXT NOT NULL,
    "consent_at" TIMESTAMP(3) NOT NULL,
    "ip_hash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'new',
    "notified_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "site_chat_leads_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "site_chat_leads_created_at_idx" ON "site_chat_leads"("created_at");
CREATE INDEX "site_chat_leads_status_created_at_idx" ON "site_chat_leads"("status", "created_at");
CREATE INDEX "site_chat_leads_phone_idx" ON "site_chat_leads"("phone");
CREATE INDEX "site_chat_leads_email_idx" ON "site_chat_leads"("email");
