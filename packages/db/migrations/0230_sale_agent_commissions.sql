ALTER TABLE "radcore"."invoices" ADD COLUMN "agent_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."sales_orders" ADD COLUMN "agent_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."invoices" ADD CONSTRAINT "invoices_agent_id_agents_party_id_fk" FOREIGN KEY ("agent_id") REFERENCES "radcore"."agents"("party_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."sales_orders" ADD CONSTRAINT "sales_orders_agent_id_agents_party_id_fk" FOREIGN KEY ("agent_id") REFERENCES "radcore"."agents"("party_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_invoices_agent" ON "radcore"."invoices" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "ix_sales_orders_agent" ON "radcore"."sales_orders" USING btree ("agent_id");
--> statement-breakpoint
SELECT radcore.audit_attach('sales_orders', keep => array['number', 'party_id', 'agent_id', 'price_list_id', 'quote_id', 'business_date', 'status',
  'notes', 'close_reason', 'ship_to_name', 'ship_to_state_code', 'paid_online', 'source', 'handed_over', 'override_version', 'override_after', 'place_of_supply', 'taxable', 'cgst', 'sgst',
  'igst', 'round_off', 'total'], redact => array['ship_to_address']);
--> statement-breakpoint
SELECT radcore.audit_attach('invoices',
  keep => array['status', 'number', 'party_id', 'agent_id', 'owner', 'price_list_id', 'business_date', 'due_date', 'notes', 'ship_to_name', 'ship_to_state_code', 'issuer_legal_name',
    'issuer_gstin', 'issuer_address_line1', 'issuer_address_line2', 'issuer_city', 'issuer_pincode', 'issuer_state_code', 'buyer_name',
    'buyer_gstin', 'buyer_state_code', 'place_of_supply', 'ecommerce_gstin', 'to_franchise', 'taxable', 'cgst', 'sgst', 'igst', 'cess', 'round_off', 'total',
    'override_version', 'override_after', 'posted_entry_id', 'cancelled_at', 'cancelled_by', 'cancel_reason', 'cancel_entry_id',
    'irn', 'irn_ack_number', 'irn_ack_date', 'irn_qr', 'irn_cancelled_at'],
  redact => array['ship_to_address', 'buyer_address_line1', 'buyer_address_line2', 'buyer_city', 'buyer_pincode']);

--> statement-breakpoint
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
CREATE INDEX "ix_commissions_invoice" ON "radcore"."commissions" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "ix_commissions_agent" ON "radcore"."commissions" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "ix_commissions_credit_note" ON "radcore"."commissions" USING btree ("credit_note_id");
--> statement-breakpoint
-- A commission row is added to, never rewritten (D-055).
REVOKE UPDATE, DELETE, TRUNCATE ON radcore.commissions FROM radcore_app;
--> statement-breakpoint
-- What an agent earns is pay: the log keeps that a row was written, never the rate or the amount.
SELECT radcore.audit_attach('commissions', keep => array['agent_id', 'invoice_id', 'credit_note_id', 'business_date', 'value', 'basis'],
  redact => array['rate', 'amount']);
