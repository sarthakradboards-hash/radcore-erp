ALTER TABLE "radcore"."items" ADD COLUMN "stocked" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- ADR-011 §6: a service item's unit is OTH (GSTN's "Others"), so GSTR-1's Table 12 never meets uqc_missing.
INSERT INTO "radcore"."units_of_measure" (code, name, decimals) VALUES ('OTH', 'Others', 2) ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "radcore"."item_categories" (name) VALUES ('Services') ON CONFLICT DO NOTHING;--> statement-breakpoint
-- The service charge (SAC 998719, repair of other goods): not stocked, so its delivery lines move no stock.
INSERT INTO "radcore"."items" (sku, name, category_id, hsn, unit, stocked)
  SELECT 'SERVICE-CHARGE', 'Service charge', c.id, '998719', 'OTH', false FROM "radcore"."item_categories" c WHERE c.name_key = 'services'
  ON CONFLICT DO NOTHING;--> statement-breakpoint
ALTER TABLE "radcore"."estimate_lines" DROP CONSTRAINT "ck_estimate_lines_kind";--> statement-breakpoint
ALTER TABLE "radcore"."estimate_lines" DROP CONSTRAINT "estimate_lines_item_id_service_parts_item_id_fk";--> statement-breakpoint
-- A free-text service line from before becomes the service charge (its words are dropped with the column).
UPDATE "radcore"."estimate_lines" SET item_id = (SELECT id FROM "radcore"."items" WHERE sku_key = 'SERVICE-CHARGE') WHERE item_id IS NULL;--> statement-breakpoint
ALTER TABLE "radcore"."estimate_lines" ALTER COLUMN "item_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."estimate_lines" DROP COLUMN "description";--> statement-breakpoint
ALTER TABLE "radcore"."estimate_lines" ADD CONSTRAINT "estimate_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "radcore"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."estimate_lines" ADD CONSTRAINT "ck_estimate_lines_kind" CHECK ("radcore"."estimate_lines"."kind" in ('part', 'service'));--> statement-breakpoint
SELECT radcore.audit_attach('items', keep => array['sku', 'sku_key', 'name', 'category_id', 'hsn', 'unit', 'barcode', 'barcode_key', 'serialised', 'has_chassis', 'active', 'stocked', 'purchase_price']);--> statement-breakpoint
SELECT radcore.audit_attach('estimate_lines', keep => array['estimate_id', 'line_no', 'kind', 'item_id', 'quantity', 'rate', 'warranty']);
