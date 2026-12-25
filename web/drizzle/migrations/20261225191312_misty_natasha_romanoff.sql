CREATE TABLE "ipo_blank_causes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ipo_id" uuid NOT NULL,
	"field_key" varchar(60) NOT NULL,
	"cause" varchar(30) NOT NULL,
	"proof" jsonb NOT NULL,
	"another_site_shows" boolean DEFAULT false NOT NULL,
	"first_seen_at" timestamp DEFAULT now() NOT NULL,
	"last_checked_at" timestamp DEFAULT now() NOT NULL,
	"resolved_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "ipo_blank_causes" ADD CONSTRAINT "ipo_blank_causes_ipo_id_ipos_id_fk" FOREIGN KEY ("ipo_id") REFERENCES "public"."ipos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ipo_blank_causes_ipo_field_idx" ON "ipo_blank_causes" USING btree ("ipo_id","field_key");--> statement-breakpoint
CREATE INDEX "ipo_blank_causes_cause_seen_idx" ON "ipo_blank_causes" USING btree ("cause","first_seen_at");