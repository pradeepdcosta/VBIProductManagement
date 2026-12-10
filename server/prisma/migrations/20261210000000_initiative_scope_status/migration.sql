-- Keep out-of-scope NPD initiatives with a status (and the history of changes) instead of deleting them.
-- Adds columns only; existing initiatives start Active (budget reviews marked Not approved make them
-- out of scope automatically, calculated by the app, not stored).
ALTER TABLE "npd_initiatives" ADD COLUMN "scope_status" TEXT NOT NULL DEFAULT 'Active',
ADD COLUMN "scope_history" JSONB;
