-- "Re-analyse the last 30 days" runs (feat/bulk-reanalysis-enterprise 2026-11-30): Enterprise only,
-- at most 6 per calendar month (IST) per workspace, enforced by the unique key (run_number 1..6).
-- Additive: a new table only. Rollback: DROP TABLE "report_reanalysis_runs";
CREATE TABLE "report_reanalysis_runs" (
    "id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "month_key" TEXT NOT NULL,
    "run_number" INTEGER NOT NULL,
    "calls_queued" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "report_reanalysis_runs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "report_reanalysis_runs_workspace_id_month_key_run_number_key" ON "report_reanalysis_runs"("workspace_id", "month_key", "run_number");
CREATE INDEX "report_reanalysis_runs_workspace_id_created_at_idx" ON "report_reanalysis_runs"("workspace_id", "created_at");
