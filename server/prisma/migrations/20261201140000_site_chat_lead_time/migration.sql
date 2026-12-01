-- Website assistant leads: the time the visitor wants to be called (feat/site-chat-sales 2026-12-01).
-- Additive: one nullable column. Rollback: ALTER TABLE "site_chat_leads" DROP COLUMN "preferred_time";
ALTER TABLE "site_chat_leads" ADD COLUMN "preferred_time" TEXT;
