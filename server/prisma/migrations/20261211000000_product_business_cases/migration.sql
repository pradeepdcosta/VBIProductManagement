-- Business cases for single products as well as whole product lines.
-- Adds columns only; existing business cases become the product line cases (product_name = '').
ALTER TABLE "business_cases" ADD COLUMN "product_name" TEXT NOT NULL DEFAULT '';
ALTER TABLE "business_cases" ADD COLUMN "include_in_line" BOOLEAN NOT NULL DEFAULT false;

DROP INDEX "business_cases_product_family_product_line_key";
CREATE UNIQUE INDEX "business_cases_product_family_product_line_product_name_key" ON "business_cases"("product_family", "product_line", "product_name");
