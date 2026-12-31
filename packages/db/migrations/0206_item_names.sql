ALTER TABLE "radcore"."delivery_lines" ADD COLUMN "item_name" text;--> statement-breakpoint
ALTER TABLE "radcore"."invoice_lines" ADD COLUMN "item_name" text;--> statement-breakpoint
ALTER TABLE "radcore"."credit_note_lines" ADD COLUMN "item_name" text;--> statement-breakpoint
ALTER TABLE "radcore"."job_work_challan_lines" ADD COLUMN "item_name" text;--> statement-breakpoint
ALTER TABLE "radcore"."supplier_return_lines" ADD COLUMN "item_name" text;--> statement-breakpoint
-- D-066 (RAD-278; the architect there). Lines posted before this hold the item's name on the day this ran, which may not
-- be the name they were issued under; earlier names are in the item's audit log. Posted lines are fixed
-- (guard_document_line), so only that guard is lifted while they're filled; the audit trigger records the change.
SELECT set_config('app.principal', 'system:migrate', true);--> statement-breakpoint
ALTER TABLE radcore.invoice_lines DISABLE TRIGGER guard_document_line;--> statement-breakpoint
UPDATE radcore.invoice_lines l SET item_name = i.name FROM radcore.items i WHERE i.id = l.item_id AND l.gst_rate IS NOT NULL;--> statement-breakpoint
ALTER TABLE radcore.invoice_lines ENABLE TRIGGER guard_document_line;--> statement-breakpoint
ALTER TABLE radcore.credit_note_lines DISABLE TRIGGER guard_document_line;--> statement-breakpoint
UPDATE radcore.credit_note_lines l SET item_name = i.name FROM radcore.items i WHERE i.id = l.item_id AND l.gst_rate IS NOT NULL;--> statement-breakpoint
ALTER TABLE radcore.credit_note_lines ENABLE TRIGGER guard_document_line;--> statement-breakpoint
ALTER TABLE radcore.delivery_lines DISABLE TRIGGER guard_document_line;--> statement-breakpoint
UPDATE radcore.delivery_lines l SET item_name = i.name FROM radcore.items i WHERE i.id = l.item_id AND l.value IS NOT NULL;--> statement-breakpoint
ALTER TABLE radcore.delivery_lines ENABLE TRIGGER guard_document_line;--> statement-breakpoint
ALTER TABLE radcore.job_work_challan_lines DISABLE TRIGGER guard_document_line;--> statement-breakpoint
UPDATE radcore.job_work_challan_lines l SET item_name = i.name FROM radcore.items i WHERE i.id = l.item_id AND l.value IS NOT NULL;--> statement-breakpoint
ALTER TABLE radcore.job_work_challan_lines ENABLE TRIGGER guard_document_line;--> statement-breakpoint
ALTER TABLE radcore.supplier_return_lines DISABLE TRIGGER guard_document_line;--> statement-breakpoint
UPDATE radcore.supplier_return_lines l SET item_name = i.name FROM radcore.items i WHERE i.id = l.item_id AND l.rate IS NOT NULL;--> statement-breakpoint
ALTER TABLE radcore.supplier_return_lines ENABLE TRIGGER guard_document_line;--> statement-breakpoint
ALTER TABLE "radcore"."delivery_lines" ADD CONSTRAINT "ck_delivery_lines_item_name" CHECK (("radcore"."delivery_lines"."item_name" is null) = ("radcore"."delivery_lines"."value" is null));--> statement-breakpoint
ALTER TABLE "radcore"."invoice_lines" ADD CONSTRAINT "ck_invoice_lines_item_name" CHECK (("radcore"."invoice_lines"."item_name" is null) = ("radcore"."invoice_lines"."gst_rate" is null));--> statement-breakpoint
ALTER TABLE "radcore"."credit_note_lines" ADD CONSTRAINT "ck_credit_note_lines_item_name" CHECK (("radcore"."credit_note_lines"."item_name" is null) = ("radcore"."credit_note_lines"."gst_rate" is null));--> statement-breakpoint
ALTER TABLE "radcore"."job_work_challan_lines" ADD CONSTRAINT "ck_job_work_challan_lines_item_name" CHECK (("radcore"."job_work_challan_lines"."item_name" is null) = ("radcore"."job_work_challan_lines"."value" is null));--> statement-breakpoint
ALTER TABLE "radcore"."supplier_return_lines" ADD CONSTRAINT "ck_supplier_return_lines_item_name" CHECK (("radcore"."supplier_return_lines"."item_name" is null) = ("radcore"."supplier_return_lines"."rate" is null));--> statement-breakpoint
-- From here a line takes the name as its posted figures are written, so no posting can leave it out. A credit note's
-- line copies the name its invoice line holds; an opening invoice's has no such line and takes the item's.
CREATE FUNCTION radcore.stamp_item_name() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, radcore, pg_temp AS $$
BEGIN
  IF to_jsonb(NEW)->>TG_ARGV[0] IS NULL THEN
    NEW.item_name := NULL;
  ELSIF NEW.item_name IS NULL THEN
    IF TG_TABLE_NAME = 'credit_note_lines' THEN
      SELECT item_name INTO NEW.item_name FROM radcore.invoice_lines WHERE id = (to_jsonb(NEW)->>'invoice_line_id')::uuid;
    END IF;
    IF NEW.item_name IS NULL THEN
      SELECT name INTO NEW.item_name FROM radcore.items WHERE id = NEW.item_id;
    END IF;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION radcore.stamp_item_name() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER stamp_item_name BEFORE INSERT OR UPDATE ON radcore.invoice_lines
  FOR EACH ROW EXECUTE FUNCTION radcore.stamp_item_name('gst_rate');--> statement-breakpoint
CREATE TRIGGER stamp_item_name BEFORE INSERT OR UPDATE ON radcore.credit_note_lines
  FOR EACH ROW EXECUTE FUNCTION radcore.stamp_item_name('gst_rate');--> statement-breakpoint
CREATE TRIGGER stamp_item_name BEFORE INSERT OR UPDATE ON radcore.delivery_lines
  FOR EACH ROW EXECUTE FUNCTION radcore.stamp_item_name('value');--> statement-breakpoint
CREATE TRIGGER stamp_item_name BEFORE INSERT OR UPDATE ON radcore.job_work_challan_lines
  FOR EACH ROW EXECUTE FUNCTION radcore.stamp_item_name('value');--> statement-breakpoint
CREATE TRIGGER stamp_item_name BEFORE INSERT OR UPDATE ON radcore.supplier_return_lines
  FOR EACH ROW EXECUTE FUNCTION radcore.stamp_item_name('rate');--> statement-breakpoint
SELECT radcore.audit_attach('invoice_lines', keep => array['invoice_id', 'line_no', 'delivery_line_id', 'item_id', 'qty', 'rate',
  'discount_percent', 'list_rate', 'list_version_id', 'hsn', 'gst_rate', 'gst_rate_source', 'taxable', 'cgst', 'sgst', 'igst', 'cess_ad_valorem', 'cess_per_unit_amount',
  'line_total', 'cost', 'delivery_taxable', 'delivery_gst', 'unit_condition', 'supply_kind', 'item_name'], owner => 'invoice_id', owner_table => 'invoices');--> statement-breakpoint
SELECT radcore.audit_attach('credit_note_lines', keep => array['credit_note_id', 'line_no', 'invoice_line_id', 'opening_invoice_line_id', 'item_id', 'hsn',
  'qty', 'picks', 'taxable', 'gst_rate', 'gst_rate_source', 'cgst', 'sgst', 'igst', 'line_total', 'cost', 'supply_kind', 'item_name'], owner => 'credit_note_id',
  owner_table => 'credit_notes');--> statement-breakpoint
SELECT radcore.audit_attach('delivery_lines', keep => array['delivery_id', 'line_no', 'order_line_id', 'item_id', 'qty', 'picks',
  'value', 'taxable', 'gst', 'item_name'], owner => 'delivery_id', owner_table => 'deliveries');--> statement-breakpoint
SELECT radcore.audit_attach('supplier_return_lines', keep => array['return_id', 'line_no', 'receipt_line_id', 'item_id', 'qty', 'picks', 'rate',
  'unbilled_qty', 'unbilled_value', 'movement_id', 'item_name'], owner => 'return_id', owner_table => 'supplier_returns');--> statement-breakpoint
SELECT radcore.audit_attach('job_work_challan_lines', keep => array['challan_id', 'line_no', 'item_id', 'qty', 'picks', 'value', 'item_name'],
  owner => 'challan_id', owner_table => 'job_work_challans');
