-- Date the epic's budget (capex / opex) was approved
ALTER TABLE "npd_epics" ADD COLUMN "approved_on" TIMESTAMP(3);
