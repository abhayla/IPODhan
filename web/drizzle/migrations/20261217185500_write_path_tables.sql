-- W2 (write path, designlog D7, D8, D34, D37): three new tables, nothing reads or writes them yet.
-- Additive only: no existing table, column or row changes. Idempotent (IF NOT EXISTS, ON CONFLICT).
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ipo_source_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ipo_id" uuid NOT NULL,
	"source_type" varchar(20) NOT NULL,
	"link" text NOT NULL,
	"published_date" date,
	"date_unknown" boolean DEFAULT false NOT NULL,
	"fingerprint" varchar(128),
	"cover_cin" varchar(21),
	"read_at" timestamp NOT NULL,
	"read_status" varchar(10) NOT NULL,
	"fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "unique_ipo_source_row" UNIQUE("ipo_id","source_type","link"),
	CONSTRAINT "ipo_source_rows_source_type_check" CHECK ("ipo_source_rows"."source_type" IN ('NSE','BSE','DRHP','RHP','ADVERT','CORRIGENDUM','ADDENDUM','PROSPECTUS','ANCHOR_REPORT','CHITTORGARH','ADMIN','LEGACY')),
	CONSTRAINT "ipo_source_rows_read_status_check" CHECK ("ipo_source_rows"."read_status" IN ('OK','PARTIAL','FAILED')),
	CONSTRAINT "ipo_source_rows_date_or_unknown_check" CHECK ("ipo_source_rows"."published_date" IS NOT NULL OR "ipo_source_rows"."date_unknown"),
	CONSTRAINT "ipo_source_rows_document_fingerprint_check" CHECK ("ipo_source_rows"."source_type" NOT IN ('DRHP','RHP','ADVERT','CORRIGENDUM','ADDENDUM','PROSPECTUS','ANCHOR_REPORT') OR "ipo_source_rows"."fingerprint" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ipo_field_winners" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ipo_id" uuid NOT NULL,
	"table_name" varchar(100) NOT NULL,
	"row_key" varchar(200) DEFAULT '' NOT NULL,
	"field_name" varchar(100) NOT NULL,
	"winner_source_row_id" uuid,
	"rule_set" varchar(20),
	"reason_code" varchar(30) NOT NULL,
	"reason_text" text,
	"decided_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "unique_ipo_field_winner" UNIQUE("ipo_id","table_name","row_key","field_name")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "regulatory_limits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_key" varchar(80) NOT NULL,
	"segment" varchar(10) DEFAULT 'ALL' NOT NULL,
	"value" jsonb NOT NULL,
	"effective_from" date,
	"effective_to" date,
	"verified" boolean NOT NULL,
	"source" text NOT NULL,
	"source_url" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "regulatory_limits_segment_check" CHECK ("regulatory_limits"."segment" IN ('ALL','MAINBOARD','SME')),
	CONSTRAINT "regulatory_limits_range_check" CHECK ("regulatory_limits"."effective_to" > "regulatory_limits"."effective_from")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ipo_source_rows" ADD CONSTRAINT "ipo_source_rows_ipo_id_ipos_id_fk" FOREIGN KEY ("ipo_id") REFERENCES "public"."ipos"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ipo_field_winners" ADD CONSTRAINT "ipo_field_winners_ipo_id_ipos_id_fk" FOREIGN KEY ("ipo_id") REFERENCES "public"."ipos"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ipo_field_winners" ADD CONSTRAINT "ipo_field_winners_winner_source_row_id_ipo_source_rows_id_fk" FOREIGN KEY ("winner_source_row_id") REFERENCES "public"."ipo_source_rows"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ipo_source_rows_ipo" ON "ipo_source_rows" USING btree ("ipo_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ipo_field_winners_source_row" ON "ipo_field_winners" USING btree ("winner_source_row_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "unique_regulatory_limit_version" ON "regulatory_limits" USING btree ("rule_key","segment",coalesce("effective_from", date '0001-01-01'));
--> statement-breakpoint
-- D37 seed: only limits read from primary text on 17 Dec 2026 (SEBI ICDR 2018 "Amended upto March 21, 2026"
-- and SEBI circular SEBI/HO/CFD/TPD1/CIR/P/2023/140 of 9 Aug 2023). effective_from NULL = in force in the
-- text read, start date not verified. Unverified limits (SME exchange start 1 Jul 2025, bid start 10:00,
-- listing-day price limits, sanity ranges) are NOT seeded: they flag only and live in code until verified.
-- The 14 Oct 2026 SEBI consultation paper is a proposal, not law, and is NOT seeded.
INSERT INTO "regulatory_limits" ("rule_key","segment","value","effective_from","effective_to","verified","source","source_url") VALUES
 ('min_application','SME','{"min_lots":2,"value_above_inr":200000}','2025-03-08',NULL,true,'ICDR reg 267(2) and proviso; footnote 489 w.e.f. 08.03.2025 (before: Rs 1,00,000)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('min_application','SME','{"value_above_inr":100000}',NULL,'2025-03-08',true,'ICDR reg 267 footnote 489 ("for the words one lakh rupees", w.e.f. 08.03.2025)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('min_application','MAINBOARD','{"min_value_inr":10000,"max_value_inr":15000}',NULL,NULL,true,'ICDR reg 47(2)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('price_band_cap_max_pct_of_floor','MAINBOARD','{"max_pct":120}',NULL,NULL,true,'ICDR reg 29(2)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('price_band_cap_max_pct_of_floor','SME','{"max_pct":120}',NULL,NULL,true,'ICDR reg 250(2)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('price_band_cap_min_pct_of_floor','MAINBOARD','{"min_pct":105}','2022-01-14',NULL,true,'ICDR reg 29(2) proviso, w.e.f. 14.1.2022; reg 250(2) SME has no such proviso','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('price_not_below_face_value','MAINBOARD','{"floor_gte_face_value":true}',NULL,NULL,true,'ICDR reg 29(3); reg 27 sets no minimum face value','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('price_not_below_face_value','SME','{"floor_gte_face_value":true}',NULL,NULL,true,'ICDR reg 250(3); reg 27 sets no minimum face value','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('ofs_max_share','SME','{"max_pct_of_issue":20,"max_pct_of_holder_pre_issue_holding":50}','2025-03-08',NULL,true,'ICDR reg 230(1)(f),(g), footnote 416 w.e.f. 08.03.2025 (before: no cap)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('ofs_min_holding_months','ALL','{"min_months":12}',NULL,NULL,true,'ICDR reg 8 (shares held 1 year before DRHP filing)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('category_split_profit_route','MAINBOARD','{"route":"6(1)","retail_min_pct":35,"nii_min_pct":15,"qib_max_pct":50}',NULL,NULL,true,'ICDR reg 32(1)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('category_split_non_profit_route','MAINBOARD','{"route":"6(2)","qib_min_pct":75,"retail_max_pct":10,"nii_max_pct":15}',NULL,NULL,true,'ICDR reg 32(2)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('nii_subsplit','MAINBOARD','{"one_third_above_inr":200000,"one_third_up_to_inr":1000000,"two_thirds_above_inr":1000000,"large_issue_min_size_cr":10000,"large_issue_effective_from":"2022-07-01"}','2022-04-01',NULL,true,'ICDR reg 32(3A), footnote 94','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('category_split','SME','{"individual_min_pct":35,"nii_min_pct":15,"qib_max_pct":50,"nii_one_third_above_lots":2,"nii_one_third_up_to_inr":1000000,"nii_two_thirds_above_inr":1000000}','2025-03-08',NULL,true,'ICDR reg 253(1),(2), individual-investor wording w.e.f. 08.03.2025','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('anchor_max_pct_of_qib','ALL','{"max_pct":60}',NULL,NULL,true,'ICDR reg 32(3)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('anchor_reserved_split','ALL','{"mutual_funds_pct_of_anchor":33.33,"insurers_pension_pct_of_anchor":6.67}','2025-12-01',NULL,true,'ICDR Schedule XIII para 10(d), footnote 794 w.e.f. 01.12.2025 (before: one third for mutual funds)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('anchor_min_bid','MAINBOARD','{"min_inr_cr":10}',NULL,NULL,true,'ICDR Schedule XIII para 10(a)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('anchor_min_bid','SME','{"min_inr_cr":2}',NULL,NULL,true,'ICDR Schedule XIII para 10(a)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('listing_timeline','ALL','{"listing_t_plus_working_days":6}',NULL,'2023-09-01',true,'SEBI circular SEBI/HO/CFD/TPD1/CIR/P/2023/140, 9 Aug 2023 (before T+3: T+6)','https://www.sebi.gov.in/sebi_data/attachdocs/aug-2023/1691580430610.pdf'),
 ('listing_timeline','ALL','{"listing_t_plus_working_days":3,"mandatory":false}','2023-09-01','2023-12-01',true,'SEBI circular SEBI/HO/CFD/TPD1/CIR/P/2023/140, para 9 (T+3 voluntary from 1 Sep 2023)','https://www.sebi.gov.in/sebi_data/attachdocs/aug-2023/1691580430610.pdf'),
 ('listing_timeline','ALL','{"listing_t_plus_working_days":3,"mandatory":true,"allotment_basis_t_plus":1,"basis_approved_before_ist":"21:00","unblock_and_credit_t_plus":2,"retail_upi_cutoff_ist":"17:00","qib_nii_closure_ist":"16:00"}','2023-12-01',NULL,true,'SEBI circular SEBI/HO/CFD/TPD1/CIR/P/2023/140, para 9 and Annexure (T+3 mandatory from 1 Dec 2023)','https://www.sebi.gov.in/sebi_data/attachdocs/aug-2023/1691580430610.pdf'),
 ('retail_individual_max_application','MAINBOARD','{"max_inr":200000}',NULL,NULL,true,'ICDR reg 2(1)(vv)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('bid_period_working_days','MAINBOARD','{"min":3,"max":10}',NULL,NULL,true,'ICDR reg 46(1)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('bid_period_working_days','SME','{"min":3,"max":10}',NULL,NULL,true,'ICDR reg 265','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('employee_discount','MAINBOARD','{"max_pct_below_net_offer_price":10}',NULL,NULL,true,'ICDR reg 30(1)(a)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('employee_discount','SME','{"max_pct_below_net_offer_price":10}',NULL,NULL,true,'ICDR reg 251(1)(a)','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('employee_allotment_max','MAINBOARD','{"max_inr":500000}',NULL,NULL,true,'ICDR reg 33 proviso','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf'),
 ('employee_allotment_max','SME','{"max_inr":500000}',NULL,NULL,true,'ICDR reg 254','https://www.sebi.gov.in/sebi_data/attachdocs/mar-2026/1774592300989.pdf')
ON CONFLICT DO NOTHING;
