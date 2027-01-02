ALTER TABLE "radcore"."items" ADD COLUMN "min_qty" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "radcore"."items" ADD CONSTRAINT "ck_items_min_qty" CHECK ("radcore"."items"."min_qty" >= 0 and "radcore"."items"."min_qty" <> 'NaN');--> statement-breakpoint
-- The trail keeps the new column's value, as it does the item's others.
SELECT radcore.audit_attach('items', keep => array['sku', 'sku_key', 'name', 'category_id', 'hsn', 'unit', 'barcode', 'barcode_key', 'serialised', 'has_chassis', 'active', 'stocked', 'purchase_price', 'weight_kg', 'min_qty']);
