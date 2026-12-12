-- Re-assert 20260908004955_left_loners on every database.
--
-- RCA: drizzle's migrate() applies a journal entry only when its `when` is above
-- MAX(created_at) in drizzle.__drizzle_migrations. 20260908004955_left_loners
-- (when 1788828595000) sits BELOW 0048_ipo_valuation_share_legs (1788945600000),
-- so a database whose newest applied entry was 0048 or later before this entry
-- existed (production, on release/prod-2026-12-07-next-patch) silently skips it
-- and keeps numeric(12,2)/(15,2) on seven columns schema.ts declares
-- numeric(18,2). The deploy's schema-drift assert then fails on that database.
-- A later `when` makes the same seven widenings run everywhere. A column already
-- at numeric(18,2) (staging) is left as it is: Postgres does not rewrite a column
-- whose type is unchanged. Lossless widening; no row changes.
ALTER TABLE "anchor_investors" ALTER COLUMN "total_amount_raised" SET DATA TYPE numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "ipo_details" ALTER COLUMN "fresh_issue" SET DATA TYPE numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "ipo_details" ALTER COLUMN "ofs_issue" SET DATA TYPE numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "ipo_details" ALTER COLUMN "min_investment" SET DATA TYPE numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "ipo_details" ALTER COLUMN "max_retail_subscription" SET DATA TYPE numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "ipo_details" ALTER COLUMN "max_employee_subscription" SET DATA TYPE numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "ipos" ALTER COLUMN "issue_size" SET DATA TYPE numeric(18, 2);
