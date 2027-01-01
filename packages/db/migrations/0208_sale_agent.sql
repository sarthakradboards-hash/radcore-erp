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
    'buyer_gstin', 'buyer_state_code', 'place_of_supply', 'ecommerce_gstin', 'taxable', 'cgst', 'sgst', 'igst', 'cess', 'round_off', 'total',
    'override_version', 'override_after', 'posted_entry_id', 'cancelled_at', 'cancelled_by', 'cancel_reason', 'cancel_entry_id',
    'irn', 'irn_ack_number', 'irn_ack_date', 'irn_qr', 'irn_cancelled_at'],
  redact => array['ship_to_address', 'buyer_address_line1', 'buyer_address_line2', 'buyer_city', 'buyer_pincode']);
