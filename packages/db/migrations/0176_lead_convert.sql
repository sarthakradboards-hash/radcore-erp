ALTER TABLE "radcore"."leads" ADD COLUMN "party_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."sales_quotes" ADD COLUMN "lead_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."leads" ADD CONSTRAINT "leads_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "radcore"."parties"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."sales_quotes" ADD CONSTRAINT "sales_quotes_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "radcore"."leads"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_leads_party" ON "radcore"."leads" USING btree ("party_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_sales_quotes_lead" ON "radcore"."sales_quotes" USING btree ("lead_id");--> statement-breakpoint
-- The new references are kept in the audit, as the other ids are (RAD-229).
SELECT radcore.audit_attach('leads', keep => array['party_id', 'name', 'owner', 'follow_up_on', 'last_enquiry_at', 'notes', 'stage',
  'lost_reason_id', 'value', 'score', 'plan_id', 'plan_step', 'follow_up_told_on'], redact => array['phone', 'email']);
--> statement-breakpoint
SELECT radcore.audit_attach('sales_quotes', keep => array['number', 'party_id', 'lead_id', 'business_date', 'valid_until', 'status', 'notes',
  'place_of_supply', 'taxable', 'cgst', 'sgst', 'igst', 'round_off', 'total']);
