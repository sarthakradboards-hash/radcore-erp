CREATE TABLE "radcore"."invoice_texts" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"after_line" smallint NOT NULL,
	"seq" smallint NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"invoice_id" uuid NOT NULL,
	CONSTRAINT "ck_invoice_texts_kind" CHECK ("radcore"."invoice_texts"."kind" in ('section', 'note') and char_length("radcore"."invoice_texts"."text") between 1 and case "radcore"."invoice_texts"."kind" when 'section' then 100 else 500 end),
	CONSTRAINT "ck_invoice_texts_place" CHECK ("radcore"."invoice_texts"."after_line" >= 0 and "radcore"."invoice_texts"."seq" >= 0)
);
--> statement-breakpoint
ALTER TABLE "radcore"."invoice_texts" ADD CONSTRAINT "invoice_texts_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "radcore"."invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_invoice_texts_place" ON "radcore"."invoice_texts" USING btree ("invoice_id","after_line","seq");
--> statement-breakpoint
CREATE TRIGGER guard_document_line BEFORE INSERT OR UPDATE OR DELETE ON radcore.invoice_texts
  FOR EACH ROW EXECUTE FUNCTION radcore.guard_document_line('invoices', 'invoice_id', 'draft');
--> statement-breakpoint
SELECT radcore.audit_attach('invoice_texts', keep => array['invoice_id', 'after_line', 'seq', 'kind', 'text'], owner => 'invoice_id', owner_table => 'invoices');
