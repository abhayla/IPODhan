-- Write path new page fields (spec rows 1c): 4 child tables and new columns. Additive only:
-- no drop, rename or type change. Nothing writes these until a reader ships.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "ipo_kpis" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ipo_id" uuid NOT NULL,
	"name" varchar(100) NOT NULL,
	"period_label" varchar(20) NOT NULL,
	"period_end" date,
	"value" numeric(18, 4) NOT NULL,
	"unit" varchar(20) NOT NULL,
	"source_row_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "unique_ipo_kpis_name_period" UNIQUE("ipo_id","name","period_label")
);
--> statement-breakpoint
CREATE TABLE "ipo_reservation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ipo_id" uuid NOT NULL,
	"category" varchar(40) NOT NULL,
	"shares" bigint,
	"pct_net_offer" numeric(6, 2),
	"pct_total_issue" numeric(6, 2),
	"max_allottees" integer,
	"source_row_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "unique_ipo_reservation_category" UNIQUE("ipo_id","category")
);
--> statement-breakpoint
CREATE TABLE "ipo_selling_shareholders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ipo_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"normalized_name" varchar(255) NOT NULL,
	"holder_type" varchar(40),
	"shares_offered" bigint,
	"amount_inr" numeric(18, 2),
	"source_row_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "unique_ipo_selling_shareholders_name" UNIQUE("ipo_id","normalized_name")
);
--> statement-breakpoint
CREATE TABLE "ipo_shareholding" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ipo_id" uuid NOT NULL,
	"holder_class" varchar(100) NOT NULL,
	"shares_pre" bigint,
	"pct_pre" numeric(6, 2),
	"shares_post" bigint,
	"pct_post" numeric(6, 2),
	"source_row_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "unique_ipo_shareholding_holder" UNIQUE("ipo_id","holder_class")
);
--> statement-breakpoint
ALTER TABLE "financial_statements" ADD COLUMN "period_end" date;--> statement-breakpoint
ALTER TABLE "financial_statements" ADD COLUMN "total_assets" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "financial_statements" ADD COLUMN "total_borrowing" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "financial_statements" ADD COLUMN "reserves" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "financial_statements" ADD COLUMN "nav" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "financial_statements" ADD COLUMN "ronw" numeric(8, 2);--> statement-breakpoint
ALTER TABLE "financial_statements" ADD COLUMN "source_row_id" uuid;--> statement-breakpoint
ALTER TABLE "ipo_details" ADD COLUMN "refund_date_is_actual" boolean;--> statement-breakpoint
ALTER TABLE "ipo_details" ADD COLUMN "credit_date_is_actual" boolean;--> statement-breakpoint
ALTER TABLE "ipo_details" ADD COLUMN "shares_pre_issue" bigint;--> statement-breakpoint
ALTER TABLE "ipo_details" ADD COLUMN "shares_post_issue" bigint;--> statement-breakpoint
ALTER TABLE "ipo_details" ADD COLUMN "market_maker_name" varchar(255);--> statement-breakpoint
ALTER TABLE "ipo_details" ADD COLUMN "market_maker_shares" bigint;--> statement-breakpoint
ALTER TABLE "ipo_details" ADD COLUMN "competitive_strengths" jsonb;--> statement-breakpoint
ALTER TABLE "listing_performance" ADD COLUMN "previous_close_price" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "listing_performance" ADD COLUMN "day_low_price" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "listing_performance" ADD COLUMN "day_high_price" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "listing_performance" ADD COLUMN "day_volume" bigint;--> statement-breakpoint
ALTER TABLE "listing_performance" ADD COLUMN "since_listing_low_price" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "listing_performance" ADD COLUMN "since_listing_high_price" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "peer_companies" ADD COLUMN "price" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "peer_companies" ADD COLUMN "face_value" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "peer_companies" ADD COLUMN "as_of_date" date;--> statement-breakpoint
ALTER TABLE "peer_companies" ADD COLUMN "source_row_id" uuid;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "qib_shares_bid" bigint;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "nii_shares_bid" bigint;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "b_nii_shares_bid" bigint;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "s_nii_shares_bid" bigint;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "retail_shares_bid" bigint;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "employee_shares_bid" bigint;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "retail_applications" integer;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "b_nii_applications" integer;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "s_nii_applications" integer;--> statement-breakpoint
ALTER TABLE "ipo_kpis" ADD CONSTRAINT "ipo_kpis_ipo_id_ipos_id_fk" FOREIGN KEY ("ipo_id") REFERENCES "public"."ipos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipo_kpis" ADD CONSTRAINT "ipo_kpis_source_row_id_ipo_source_rows_id_fk" FOREIGN KEY ("source_row_id") REFERENCES "public"."ipo_source_rows"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipo_reservation" ADD CONSTRAINT "ipo_reservation_ipo_id_ipos_id_fk" FOREIGN KEY ("ipo_id") REFERENCES "public"."ipos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipo_reservation" ADD CONSTRAINT "ipo_reservation_source_row_id_ipo_source_rows_id_fk" FOREIGN KEY ("source_row_id") REFERENCES "public"."ipo_source_rows"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipo_selling_shareholders" ADD CONSTRAINT "ipo_selling_shareholders_ipo_id_ipos_id_fk" FOREIGN KEY ("ipo_id") REFERENCES "public"."ipos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipo_selling_shareholders" ADD CONSTRAINT "ipo_selling_shareholders_source_row_id_ipo_source_rows_id_fk" FOREIGN KEY ("source_row_id") REFERENCES "public"."ipo_source_rows"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipo_shareholding" ADD CONSTRAINT "ipo_shareholding_ipo_id_ipos_id_fk" FOREIGN KEY ("ipo_id") REFERENCES "public"."ipos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipo_shareholding" ADD CONSTRAINT "ipo_shareholding_source_row_id_ipo_source_rows_id_fk" FOREIGN KEY ("source_row_id") REFERENCES "public"."ipo_source_rows"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_statements" ADD CONSTRAINT "financial_statements_source_row_id_ipo_source_rows_id_fk" FOREIGN KEY ("source_row_id") REFERENCES "public"."ipo_source_rows"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_companies" ADD CONSTRAINT "peer_companies_source_row_id_ipo_source_rows_id_fk" FOREIGN KEY ("source_row_id") REFERENCES "public"."ipo_source_rows"("id") ON DELETE set null ON UPDATE no action;