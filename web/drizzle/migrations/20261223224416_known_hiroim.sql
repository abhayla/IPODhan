ALTER TABLE "document_field_receipts" ADD COLUMN "quote" text;--> statement-breakpoint
ALTER TABLE "document_field_receipts" ADD COLUMN "page" integer;--> statement-breakpoint
ALTER TABLE "document_field_receipts" ADD COLUMN "derived_from" jsonb;