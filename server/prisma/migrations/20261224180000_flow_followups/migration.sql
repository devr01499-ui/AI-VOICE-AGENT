-- "After the call" follow-ups (owner 2026-12-24): the separate one-per-account Workflows page is
-- removed; each conversational agent can have its own follow-ups instead (up to 5 switched on per
-- account). Adds workflows.agent_id and replaces the one-per-account unique index with one per
-- (account, agent); the owner approved replacing that index. No table, column or row is deleted.
-- Rows from the old page (agent_id NULL) are paused and their unfinished runs stopped, so nothing
-- they planned is sent after the page is gone.
-- Rollback: ALTER TABLE "workflows" DROP CONSTRAINT "workflows_agent_id_fkey";
--   DROP INDEX "workflows_user_id_agent_id_key"; DROP INDEX "workflows_user_id_idx";
--   ALTER TABLE "workflows" DROP COLUMN "agent_id";
--   CREATE UNIQUE INDEX "workflows_user_id_key" ON "workflows"("user_id"); (only while each account has at most one row)

-- AlterTable
ALTER TABLE "workflows" ADD COLUMN "agent_id" TEXT;

-- DropIndex (replaced by the per-agent unique index below)
DROP INDEX IF EXISTS "workflows_user_id_key";

-- CreateIndex
CREATE INDEX "workflows_user_id_idx" ON "workflows"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "workflows_user_id_agent_id_key" ON "workflows"("user_id", "agent_id");

-- AddForeignKey
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Data: rows from the removed Workflows page stop (paused; unfinished runs stopped).
UPDATE "workflow_runs" SET "status" = 'stopped', "outcome" = 'moved_to_flow_builder', "next_run_at" = NULL, "locked_by" = NULL, "locked_at" = NULL, "completed_at" = CURRENT_TIMESTAMP
  WHERE "status" IN ('pending', 'waiting', 'running') AND "workflow_id" IN (SELECT "id" FROM "workflows" WHERE "agent_id" IS NULL);
UPDATE "workflows" SET "status" = 'paused' WHERE "agent_id" IS NULL AND "status" = 'active';
