DROP INDEX "radcore"."ux_opening_balance_lines_place";--> statement-breakpoint
ALTER TABLE "radcore"."opening_balance_lines" ADD COLUMN "unitless_location_id" uuid GENERATED ALWAYS AS (case when jsonb_array_length(units) = 0 then location_id end) STORED;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_opening_balance_lines_place" ON "radcore"."opening_balance_lines" USING btree ("opening_id","item_id","unitless_location_id");--> statement-breakpoint
SELECT radcore.audit_attach('opening_balance_lines', keep => array['opening_id', 'line_no', 'item_id', 'location_id', 'qty', 'value', 'units', 'unitless_location_id'],
  owner => 'opening_id', owner_table => 'opening_balances');
