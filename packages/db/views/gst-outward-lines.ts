// What GSTR-1 reads (M5-04, RAD-154; ADR-010 §1, §2, §3): invoice and credit note lines, a note's amounts positive. The
// supply kind is read, never guessed from the rate (the architect on RAD-154).
import { sql } from 'drizzle-orm';
import { boolean, date, numeric, text, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vGstOutwardLines = radcore.view('gst_outward_lines', {
  documentTable: text(),
  documentId: uuid(),
  documentNumber: text(),
  status: text(),
  documentDate: date({ mode: 'string' }),
  invoiceId: uuid(),
  invoiceNumber: text(),
  invoiceDate: date({ mode: 'string' }),
  invoiceValue: numeric(),
  buyerGstin: text(),
  placeOfSupply: text(),
  issuerStateCode: text(),
  ecommerceGstin: text(),
  late: boolean(),
  lineId: uuid(),
  hsn: text(),
  uqc: text(),
  qty: numeric(),
  gstRate: numeric(),
  supplyKind: text(),
  taxable: numeric(),
  cgst: numeric(),
  sgst: numeric(),
  igst: numeric(),
  cess: numeric(),
  // A credit note's own total, not its invoice's, for 9B (the auditor on #457).
  documentValue: numeric(),
}).as(sql`select 'invoices' as document_table, i.id as document_id, i.number as document_number, i.status, i.business_date as document_date,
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
  where n.status <> 'draft'`);
