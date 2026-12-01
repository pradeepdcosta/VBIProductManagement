-- Keep out-of-scope epics with a status (and the history of changes) instead of deleting them
ALTER TABLE "npd_epics" ADD COLUMN "scope_status" TEXT NOT NULL DEFAULT 'Active',
ADD COLUMN "scope_history" JSONB;
