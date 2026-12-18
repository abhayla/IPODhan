-- W10 (write path, designlog D31): two new tables, nothing reads them until the resolver (W6).
-- Additive only; idempotent.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ipo_field_overrides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ipo_id" uuid NOT NULL,
	"table_name" varchar(100) NOT NULL,
	"row_key" varchar(200) DEFAULT '' NOT NULL,
	"field_name" varchar(100) NOT NULL,
	"decision" varchar(20) NOT NULL,
	"source_order" jsonb,
	"admin_source_row_id" uuid,
	"reason" text NOT NULL,
	"created_by" varchar(100) NOT NULL,
	"batch_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "unique_ipo_field_override" UNIQUE("ipo_id","table_name","row_key","field_name"),
	CONSTRAINT "ipo_field_overrides_decision_check" CHECK (("ipo_field_overrides"."decision" = 'ADMIN_WINS' AND "ipo_field_overrides"."source_order" IS NULL) OR ("ipo_field_overrides"."decision" = 'SOURCE_ORDER' AND "ipo_field_overrides"."source_order" IS NOT NULL AND "ipo_field_overrides"."admin_source_row_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "write_path_rule_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_set" varchar(20) NOT NULL,
	"field_group" varchar(40),
	"reason" text NOT NULL,
	"changed_by" varchar(100) NOT NULL,
	"old_order" jsonb NOT NULL,
	"new_order" jsonb NOT NULL,
	"changed_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "ipo_field_overrides" ADD CONSTRAINT "ipo_field_overrides_ipo_id_ipos_id_fk" FOREIGN KEY ("ipo_id") REFERENCES "public"."ipos"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "ipo_field_overrides" ADD CONSTRAINT "ipo_field_overrides_admin_source_row_id_ipo_source_rows_id_fk" FOREIGN KEY ("admin_source_row_id") REFERENCES "public"."ipo_source_rows"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ipo_field_overrides_field" ON "ipo_field_overrides" USING btree ("table_name","field_name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_write_path_rule_changes_set" ON "write_path_rule_changes" USING btree ("rule_set","changed_at");