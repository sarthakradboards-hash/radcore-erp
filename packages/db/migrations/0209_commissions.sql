CREATE TABLE "radcore"."commissions" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agent_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"credit_note_id" uuid,
	"business_date" date NOT NULL,
	"value" numeric(18, 2) NOT NULL,
	"basis" text NOT NULL,
	"rate" numeric(18, 2) NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	CONSTRAINT "ck_commissions_value" CHECK ("radcore"."commissions"."value" <> 'NaN'),
	CONSTRAINT "ck_commissions_rate" CHECK ("radcore"."commissions"."rate" >= 0 and "radcore"."commissions"."rate" <> 'NaN'),
	CONSTRAINT "ck_commissions_amount" CHECK ("radcore"."commissions"."amount" <> 'NaN'),
	CONSTRAINT "ck_commissions_basis" CHECK ("radcore"."commissions"."basis" in ('percent', 'fixed'))
);
--> statement-breakpoint
ALTER TABLE "radcore"."commissions" ADD CONSTRAINT "commissions_agent_id_agents_party_id_fk" FOREIGN KEY ("agent_id") REFERENCES "radcore"."agents"("party_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."commissions" ADD CONSTRAINT "commissions_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "radcore"."invoices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."commissions" ADD CONSTRAINT "commissions_credit_note_id_credit_notes_id_fk" FOREIGN KEY ("credit_note_id") REFERENCES "radcore"."credit_notes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_commissions_date" ON "radcore"."commissions" USING btree ("business_date","agent_id");--> statement-breakpoint
CREATE INDEX "ix_commissions_invoice" ON "radcore"."commissions" USING btree ("invoice_id");
--> statement-breakpoint
-- A commission row is added to, never rewritten (D-055).
REVOKE UPDATE, DELETE, TRUNCATE ON radcore.commissions FROM radcore_app;
--> statement-breakpoint
-- What an agent earns is pay: the log keeps that a row was written, never the rate or the amount.
SELECT radcore.audit_attach('commissions', keep => array['agent_id', 'invoice_id', 'credit_note_id', 'business_date', 'value', 'basis'],
  redact => array['rate', 'amount']);
