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
	"value" jsonb NOT NULL,
	"reason" text NOT NULL,
	"created_by" varchar(100) NOT NULL,
	"batch_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "unique_ipo_field_override" UNIQUE("ipo_id","table_name","row_key","field_name")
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
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ipo_field_overrides_field" ON "ipo_field_overrides" USING btree ("table_name","field_name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_write_path_rule_changes_set" ON "write_path_rule_changes" USING btree ("rule_set","changed_at");