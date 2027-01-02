ALTER TABLE "radcore"."parties" ADD COLUMN "merged_into" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."parties" ADD CONSTRAINT "parties_merged_into_parties_id_fk" FOREIGN KEY ("merged_into") REFERENCES "radcore"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_parties_merged_into" ON "radcore"."parties" USING btree ("merged_into");--> statement-breakpoint
ALTER TABLE "radcore"."parties" ADD CONSTRAINT "ck_parties_merged" CHECK ("radcore"."parties"."merged_into" is null or (not "radcore"."parties"."active" and "radcore"."parties"."merged_into" <> "radcore"."parties"."id"));
--> statement-breakpoint
-- A table that gains a column is attached again (ADR-005 §5).
SELECT radcore.audit_attach('parties',
  keep => array['name', 'customer', 'dealer', 'franchisee', 'supplier', 'gstin', 'pan', 'composition', 'overseas', 'state_code', 'ship_state_code',
    'credit_days', 'credit_limit', 'active', 'system_key', 'country', 'currency', 'merged_into'],
  redact => array['phone', 'email', 'address_line1', 'address_line2', 'city', 'pincode', 'ship_address_line1', 'ship_address_line2', 'ship_city',
    'ship_pincode']);
