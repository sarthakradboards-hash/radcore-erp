ALTER TABLE "radcore"."sales_order_lines" ADD COLUMN "warranty" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."sales_orders" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "radcore"."sales_order_lines" ADD CONSTRAINT "ck_sales_order_lines_warranty" CHECK (not "radcore"."sales_order_lines"."warranty" or "radcore"."sales_order_lines"."rate" = 0);--> statement-breakpoint
ALTER TABLE "radcore"."sales_orders" ADD CONSTRAINT "ck_sales_orders_source" CHECK ("radcore"."sales_orders"."source" is null or "radcore"."sales_orders"."source" = 'job');

--> statement-breakpoint
-- RAD-187 (M6-W8; ADR-011 §6). The two new columns join their tables' audit trails.
SELECT radcore.audit_attach('sales_orders', keep => array['number', 'party_id', 'price_list_id', 'quote_id', 'business_date', 'status',
  'notes', 'close_reason', 'ship_to_name', 'ship_to_state_code', 'paid_online', 'source', 'override_version', 'override_after', 'place_of_supply', 'taxable', 'cgst', 'sgst',
  'igst', 'round_off', 'total'], redact => array['ship_to_address']);
--> statement-breakpoint
SELECT radcore.audit_attach('sales_order_lines', keep => array['order_id', 'line_no', 'item_id', 'qty', 'rate', 'discount_percent',
  'list_rate', 'list_version_id', 'warranty', 'gst_rate', 'gst_rate_source', 'taxable', 'cgst', 'sgst', 'igst', 'line_total'],
  owner => 'order_id', owner_table => 'sales_orders');
