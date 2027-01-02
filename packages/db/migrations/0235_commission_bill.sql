CREATE TABLE "radcore"."commission_bill_lines" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agent_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"bill_id" uuid NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"up_to" date NOT NULL,
	CONSTRAINT "ck_commission_bill_lines_amount" CHECK ("radcore"."commission_bill_lines"."amount" <> 'NaN')
);
--> statement-breakpoint
ALTER TABLE "radcore"."commission_bill_lines" ADD CONSTRAINT "commission_bill_lines_agent_id_agents_party_id_fk" FOREIGN KEY ("agent_id") REFERENCES "radcore"."agents"("party_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."commission_bill_lines" ADD CONSTRAINT "commission_bill_lines_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "radcore"."invoices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."commission_bill_lines" ADD CONSTRAINT "commission_bill_lines_bill_id_purchase_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "radcore"."purchase_bills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_commission_bill_lines_agent" ON "radcore"."commission_bill_lines" USING btree ("agent_id","invoice_id");--> statement-breakpoint
CREATE INDEX "ix_commission_bill_lines_invoice" ON "radcore"."commission_bill_lines" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "ix_commission_bill_lines_bill" ON "radcore"."commission_bill_lines" USING btree ("bill_id");--> statement-breakpoint
-- Kept as written: only a bill thrown away takes its lines (ADR-008 §7c).
REVOKE UPDATE, DELETE, TRUNCATE ON radcore.commission_bill_lines FROM radcore_app;--> statement-breakpoint
SELECT radcore.audit_attach('commission_bill_lines', keep => array['agent_id', 'invoice_id', 'bill_id', 'up_to'], redact => array['amount']);
