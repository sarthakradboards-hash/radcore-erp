DROP INDEX "radcore"."ux_sales_quotes_lead";--> statement-breakpoint
ALTER TABLE "radcore"."sales_quotes" ADD COLUMN "live_lead_id" uuid GENERATED ALWAYS AS (case when status in ('draft', 'sent', 'accepted') then lead_id end) STORED;--> statement-breakpoint
ALTER TABLE "radcore"."sales_quotes" ADD COLUMN "email_queued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "radcore"."sales_quotes" ADD COLUMN "emailed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "radcore"."sales_quotes" ADD COLUMN "emailed_by" text;--> statement-breakpoint
CREATE INDEX "ix_sales_quotes_lead" ON "radcore"."sales_quotes" USING btree ("lead_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_sales_quotes_live_lead" ON "radcore"."sales_quotes" USING btree ("live_lead_id");--> statement-breakpoint
-- Who emailed a quote and when is kept in the audit (RAD-229).
SELECT radcore.audit_attach('sales_quotes', keep => array['number', 'party_id', 'lead_id', 'business_date', 'valid_until', 'status', 'notes',
  'place_of_supply', 'taxable', 'cgst', 'sgst', 'igst', 'round_off', 'total', 'email_queued_at', 'emailed_at', 'emailed_by', 'live_lead_id']);
