-- M-ID (OD-248 to OD-256): identity rules, held claims, link verdicts, shadow observations. Additive; idempotent.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "identity_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"claim_key" varchar(320) NOT NULL,
	"ipo_id" uuid,
	"incoming_slug" varchar(255) NOT NULL,
	"claim" jsonb NOT NULL,
	"reason" text NOT NULL,
	"candidates" jsonb NOT NULL,
	"first_seen_at" timestamp NOT NULL,
	"last_seen_at" timestamp NOT NULL,
	"last_checked_at" timestamp,
	"escalated_at" timestamp,
	"state" varchar(10) DEFAULT 'OPEN' NOT NULL,
	"closed_at" timestamp,
	"decision_note" text,
	CONSTRAINT "identity_holds_state_check" CHECK ("identity_holds"."state" IN ('OPEN','RESOLVED','DECIDED','EXPIRED'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "identity_link_verdicts" (
	"ipo_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid,
	"page_id" varchar(20) NOT NULL,
	"page_verdict" varchar(4),
	"score" numeric(6, 2),
	"judged_at" timestamp,
	"read_failed_at" timestamp,
	CONSTRAINT "identity_link_verdicts_verdict_check" CHECK ("identity_link_verdicts"."page_verdict" IN ('PASS','FAIL'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "identity_observations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"kind" varchar(20) NOT NULL,
	"claim_key" varchar(320) NOT NULL,
	"ipo_id" uuid,
	"observed_on" date NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "identity_rules" (
	"rule_key" varchar(60) PRIMARY KEY NOT NULL,
	"value" numeric(12, 4) NOT NULL,
	"user_id" uuid,
	"updated_by" varchar(100) DEFAULT 'seed' NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "identity_holds" ADD CONSTRAINT "identity_holds_user_id_admin_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "identity_holds" ADD CONSTRAINT "identity_holds_ipo_id_ipos_id_fk" FOREIGN KEY ("ipo_id") REFERENCES "public"."ipos"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "identity_link_verdicts" ADD CONSTRAINT "identity_link_verdicts_ipo_id_ipos_id_fk" FOREIGN KEY ("ipo_id") REFERENCES "public"."ipos"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "identity_link_verdicts" ADD CONSTRAINT "identity_link_verdicts_user_id_admin_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "identity_observations" ADD CONSTRAINT "identity_observations_user_id_admin_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "identity_observations" ADD CONSTRAINT "identity_observations_ipo_id_ipos_id_fk" FOREIGN KEY ("ipo_id") REFERENCES "public"."ipos"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "identity_rules" ADD CONSTRAINT "identity_rules_user_id_admin_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "unique_identity_hold_open_claim" ON "identity_holds" USING btree ("claim_key") WHERE "identity_holds"."state" = 'OPEN';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_identity_holds_state" ON "identity_holds" USING btree ("state","first_seen_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_identity_observations_claim" ON "identity_observations" USING btree ("kind","claim_key","observed_on");
--> statement-breakpoint
INSERT INTO "identity_rules" ("rule_key", "value") VALUES
('link.name_min', 0.7),
('link.min_score', 9),
('link.min_margin', 3),
('link.name_097', 6),
('link.name_090', 4),
('link.name_080', 2.5),
('link.name_070', 1),
('link.name_below', -3),
('link.open_same', 5),
('link.open_one_day', 1),
('link.open_near', -1),
('link.open_far', -6),
('link.close_same', 3),
('link.close_one_day', 0),
('link.close_differs', -3),
('link.isin_same', 10),
('link.isin_differs', -10),
('link.segment_differs', -8),
('link.size_within', 3),
('link.size_outside', -1),
('link.size_tolerance', 0.02),
('link.listing_same', 2),
('link.page_reads_per_run', 10),
('early.name_min', 0.7),
('early.name_lead', 0.1),
('early.window_days', 180),
('early.sample_size', 10),
('hold.listed_escalate_days', 3),
('hold.expire_days', 30),
('lookup.daily_cap_per_claim', 1),
('lookup.claims_per_run', 60),
('fill.recent_days', 400)
ON CONFLICT ("rule_key") DO NOTHING;
