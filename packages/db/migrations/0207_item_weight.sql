ALTER TABLE "radcore"."items" ADD COLUMN "weight_kg" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "radcore"."items" ADD CONSTRAINT "ck_items_weight_kg" CHECK ("radcore"."items"."weight_kg" > 0 and "radcore"."items"."weight_kg" <> 'NaN');--> statement-breakpoint
SELECT radcore.audit_attach('items', keep => array['sku', 'sku_key', 'name', 'category_id', 'hsn', 'unit', 'barcode', 'barcode_key', 'serialised', 'has_chassis', 'active', 'stocked', 'purchase_price', 'weight_kg']);
