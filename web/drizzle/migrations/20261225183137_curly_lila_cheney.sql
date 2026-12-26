CREATE TABLE "document_field_states" (
	"document_id" uuid PRIMARY KEY NOT NULL,
	"reader_version" varchar(50) NOT NULL,
	"answers" jsonb NOT NULL,
	"read_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "document_field_states" ADD CONSTRAINT "document_field_states_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;