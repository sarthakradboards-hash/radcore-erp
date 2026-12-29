CREATE TABLE "radcore"."invoice_emails" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"queued_at" timestamp with time zone NOT NULL,
	"link_id" uuid,
	"emailed_at" timestamp with time zone,
	"emailed_by" text
);
--> statement-breakpoint
ALTER TABLE "radcore"."invoice_emails" ADD CONSTRAINT "invoice_emails_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "radcore"."invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_invoice_emails_invoice" ON "radcore"."invoice_emails" USING btree ("invoice_id");--> statement-breakpoint
-- RAD-263 (ADR-005 §7b): an invoice's email sits beside the posted invoice. Who sent it and when is audited, as part of its invoice.
SELECT radcore.audit_attach('invoice_emails', keep => array['invoice_id', 'queued_at', 'link_id', 'emailed_at', 'emailed_by'], owner => 'invoice_id', owner_table => 'invoices');
