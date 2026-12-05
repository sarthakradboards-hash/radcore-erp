ALTER TABLE "radcore"."jobs" ADD COLUMN "order_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD COLUMN "delivery_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD CONSTRAINT "jobs_order_id_sales_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "radcore"."sales_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD CONSTRAINT "jobs_delivery_id_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "radcore"."deliveries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD CONSTRAINT "jobs_orderId_unique" UNIQUE("order_id");--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD CONSTRAINT "jobs_deliveryId_unique" UNIQUE("delivery_id");
--> statement-breakpoint
-- RAD-187 (M6-W8; ADR-011 §6). The job's bill is audited with the job.
SELECT radcore.audit_attach('jobs', keep => array['number', 'status', 'party_id', 'item_id', 'model_text', 'product_type_id', 'serial_no', 'unit_id', 'colour', 'issue', 'note',
  'items_left', 'warranty', 'sold_on', 'warranty_reason', 'technician_id', 'technician_seen_at', 'outcome', 'order_id', 'delivery_id']);
