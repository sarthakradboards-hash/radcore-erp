DROP VIEW "radcore"."gst_outward_lines";--> statement-breakpoint
ALTER TABLE "radcore"."credit_note_lines" ALTER COLUMN "invoice_line_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."credit_notes" ALTER COLUMN "invoice_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."credit_note_lines" ADD COLUMN "opening_invoice_line_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."credit_note_lines" ADD COLUMN "hsn" text;--> statement-breakpoint
ALTER TABLE "radcore"."credit_notes" ADD COLUMN "opening_invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."credit_notes" ADD COLUMN "buyer_gstin" text;--> statement-breakpoint
ALTER TABLE "radcore"."credit_notes" ADD COLUMN "issuer_state_code" text;--> statement-breakpoint
ALTER TABLE "radcore"."credit_note_lines" ADD CONSTRAINT "fk_credit_note_lines_opening_line" FOREIGN KEY ("opening_invoice_line_id") REFERENCES "radcore"."opening_invoice_lines"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."credit_notes" ADD CONSTRAINT "credit_notes_opening_invoice_id_opening_invoices_id_fk" FOREIGN KEY ("opening_invoice_id") REFERENCES "radcore"."opening_invoices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_credit_note_lines_opening_line" ON "radcore"."credit_note_lines" USING btree ("opening_invoice_line_id");--> statement-breakpoint
CREATE INDEX "ix_credit_notes_opening_invoice" ON "radcore"."credit_notes" USING btree ("opening_invoice_id");--> statement-breakpoint
ALTER TABLE "radcore"."credit_note_lines" ADD CONSTRAINT "ck_credit_note_lines_source" CHECK (num_nonnulls("radcore"."credit_note_lines"."invoice_line_id", "radcore"."credit_note_lines"."opening_invoice_line_id") = 1);--> statement-breakpoint
ALTER TABLE "radcore"."credit_notes" ADD CONSTRAINT "ck_credit_notes_source" CHECK (num_nonnulls("radcore"."credit_notes"."invoice_id", "radcore"."credit_notes"."opening_invoice_id") = 1 and ("radcore"."credit_notes"."opening_invoice_id" is null
    or ("radcore"."credit_notes"."kind" = 'value' and ("radcore"."credit_notes"."status" = 'draft' or "radcore"."credit_notes"."issuer_state_code" is not null))));--> statement-breakpoint
CREATE VIEW "radcore"."v_opening_credited" AS (select l.opening_invoice_line_id as line_id, sum(l.taxable) as taxable, sum(l.cgst + l.sgst + l.igst) as tax
  from radcore.credit_note_lines l join radcore.credit_notes n on n.id = l.credit_note_id and n.status = 'posted'
  where l.opening_invoice_line_id is not null group by l.opening_invoice_line_id);--> statement-breakpoint
CREATE VIEW "radcore"."gst_outward_lines" AS (select 'invoices' as document_table, i.id as document_id, i.number as document_number, i.status, i.business_date as document_date,
    i.id as invoice_id, i.number as invoice_number, i.business_date as invoice_date, i.total as invoice_value, i.buyer_gstin, i.place_of_supply,
    i.issuer_state_code, i.ecommerce_gstin, false as late, l.id as line_id, l.hsn, it.unit as uqc, l.qty, l.gst_rate,
    l.supply_kind,
    l.taxable, l.cgst, l.sgst, l.igst, l.cess_ad_valorem + l.cess_per_unit_amount as cess, i.total as document_value
  from radcore.invoices i join radcore.invoice_lines l on l.invoice_id = i.id join radcore.items it on it.id = l.item_id
  where i.status <> 'draft'
  union all
  select 'credit_notes', n.id, n.number, n.status, n.business_date, i.id, i.number, i.business_date, i.total, i.buyer_gstin, i.place_of_supply,
    i.issuer_state_code, i.ecommerce_gstin, n.late, l.id, il.hsn, it.unit, coalesce(l.qty, 0), l.gst_rate,
    l.supply_kind,
    l.taxable, l.cgst, l.sgst, l.igst, 0, n.total
  from radcore.credit_notes n join radcore.credit_note_lines l on l.credit_note_id = n.id
    join radcore.invoice_lines il on il.id = l.invoice_line_id join radcore.invoices i on i.id = n.invoice_id
    join radcore.items it on it.id = il.item_id
  where n.status <> 'draft'
  union all
  -- A note against an opening invoice (RAD-166) names Vyapar's number and date, and B2C large is judged on all it billed.
  select 'credit_notes', n.id, n.number, n.status, n.business_date, o.id, o.number, o.document_date,
    (select sum(ol.taxable + ol.tax) from radcore.opening_invoice_lines ol where ol.document_id = o.id), n.buyer_gstin, o.place_of_supply,
    n.issuer_state_code, null, n.late, l.id, l.hsn, it.unit, 0, l.gst_rate, l.supply_kind, l.taxable, l.cgst, l.sgst, l.igst, 0, n.total
  from radcore.credit_notes n join radcore.credit_note_lines l on l.credit_note_id = n.id
    join radcore.opening_invoices o on o.id = n.opening_invoice_id join radcore.items it on it.id = l.item_id
  where n.status <> 'draft');--> statement-breakpoint
-- A recreated view gets the default privileges again, and a new one gets them: reads only.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.gst_outward_lines, radcore.v_opening_credited FROM radcore_app;
--> statement-breakpoint
SELECT radcore.audit_attach('credit_notes',
  keep => array['status', 'number', 'kind', 'invoice_id', 'opening_invoice_id', 'buyer_gstin', 'issuer_state_code', 'party_id', 'owner', 'business_date',
    'location_id', 'reason', 'refund_amount', 'refund_account_id', 'late', 'taxable', 'cgst', 'sgst', 'igst', 'round_off', 'total', 'posted_entry_id',
    'cancelled_at', 'cancelled_by', 'cancel_reason', 'cancel_entry_id']);
--> statement-breakpoint
SELECT radcore.audit_attach('credit_note_lines', keep => array['credit_note_id', 'line_no', 'invoice_line_id', 'opening_invoice_line_id', 'item_id', 'hsn',
  'qty', 'picks', 'taxable', 'gst_rate', 'gst_rate_source', 'cgst', 'sgst', 'igst', 'line_total', 'cost', 'supply_kind'], owner => 'credit_note_id',
  owner_table => 'credit_notes');
