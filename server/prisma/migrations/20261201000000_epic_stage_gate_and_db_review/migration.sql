-- Epic-level development stage gate and budget reviews (start blank)
ALTER TABLE "npd_epics" ADD COLUMN "stages" JSONB DEFAULT '{}',
ADD COLUMN "db_review" JSONB;
