CREATE TABLE "listing_daily_closes" (
	"ipo_id" uuid NOT NULL,
	"trade_date" date NOT NULL,
	"exchange" varchar(3) NOT NULL,
	"high_price" numeric(10, 2),
	"low_price" numeric(10, 2),
	"close_price" numeric(10, 2),
	"previous_close_price" numeric(10, 2),
	"volume" bigint,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "listing_daily_closes_ipo_id_trade_date_pk" PRIMARY KEY("ipo_id","trade_date")
);
--> statement-breakpoint
ALTER TABLE "listing_daily_closes" ADD CONSTRAINT "listing_daily_closes_ipo_id_ipos_id_fk" FOREIGN KEY ("ipo_id") REFERENCES "public"."ipos"("id") ON DELETE cascade ON UPDATE no action;