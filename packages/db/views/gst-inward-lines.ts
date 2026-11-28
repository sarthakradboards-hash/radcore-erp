// What GSTR-3B reads of purchases (M5-06, RAD-155; ADR-010 §1, §6; ADR-009 §2, §5): every line of a posted or
// cancelled purchase bill and expense, and every debit of a posted or cancelled supplier return, with the supplier's
// kind, its credit as posting claimed it (and why none), and its reverse-charge tax. Each counts in its own month: a
// document dated its business day (sign 1) and, once cancelled, again on its cancel's day (sign -1); a return lowers its
// bill line's credit in the return's month (sign -1, CA-52), its cancel puts it back. lib-gst reads it here (§1).
import { sql } from 'drizzle-orm';
import { boolean, date, integer, numeric, text, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vGstInwardLines = radcore.view('gst_inward_lines', {
  documentTable: text(),
  documentId: uuid(),
  lineId: uuid(),
  documentDate: date({ mode: 'string' }),
  sign: integer(),
  supplierInvoiceDate: date({ mode: 'string' }),
  registered: boolean(),
  composition: boolean(),
  overseas: boolean(),
  intraState: boolean(),
  gstRate: numeric(),
  taxable: numeric(),
  cgst: numeric(),
  sgst: numeric(),
  igst: numeric(),
  rcmCgst: numeric(),
  rcmSgst: numeric(),
  rcmIgst: numeric(),
  creditCgst: numeric(),
  creditSgst: numeric(),
  creditIgst: numeric(),
  creditReason: text(),
}).as(sql`with ours as (select state_code from radcore.company limit 1),
  base as (
    select 'purchase_bills' as document_table, b.id as document_id, l.id as line_id, b.status, b.business_date,
      ce.business_date as cancel_date, b.supplier_invoice_date, b.supplier_gstin is not null as registered, p.composition, p.overseas,
      p.state_code = (select state_code from ours) as intra_state, l.gst_rate, l.taxable, l.cgst, l.sgst, l.igst, l.rcm_cgst, l.rcm_sgst, l.rcm_igst,
      l.credit_cgst, l.credit_sgst, l.credit_igst, l.credit_reason
    from radcore.purchase_bills b join radcore.purchase_bill_lines l on l.bill_id = b.id join radcore.parties p on p.id = b.party_id
      left join radcore.journal_entries ce on ce.id = b.cancel_entry_id
    where b.status <> 'draft'
    union all
    select 'expenses', e.id, l.id, e.status, e.business_date, ce.business_date, e.supplier_invoice_date, e.supplier_gstin is not null,
      coalesce(p.composition, false), coalesce(p.overseas, false), coalesce(p.state_code, (select state_code from ours)) = (select state_code from ours),
      l.gst_rate, l.taxable, l.cgst, l.sgst, l.igst, l.rcm_cgst, l.rcm_sgst, l.rcm_igst, l.credit_cgst, l.credit_sgst, l.credit_igst, l.credit_reason
    from radcore.expenses e join radcore.expense_lines l on l.expense_id = e.id left join radcore.parties p on p.id = e.party_id
      left join radcore.journal_entries ce on ce.id = e.cancel_entry_id
    where e.status <> 'draft'
    union all
    -- A return's debit lowers what its bill line claimed: all its heads when the line claimed, none when it claimed nothing.
    select 'supplier_returns', r.id, d.id, r.status, r.business_date, coalesce(ce.business_date, (r.cancelled_at at time zone 'Asia/Kolkata')::date),
      b.supplier_invoice_date, b.supplier_gstin is not null, p.composition, p.overseas, p.state_code = (select state_code from ours),
      d.gst_rate, d.taxable, d.cgst, d.sgst, d.igst, null, null, null,
      case when bl.credit_reason is null then d.cgst else 0 end, case when bl.credit_reason is null then d.sgst else 0 end,
      case when bl.credit_reason is null then d.igst else 0 end, bl.credit_reason
    from radcore.supplier_returns r join radcore.supplier_return_debits d on d.return_id = r.id
      join radcore.purchase_bill_lines bl on bl.id = d.bill_line_id join radcore.purchase_bills b on b.id = d.bill_id
      join radcore.parties p on p.id = b.party_id left join radcore.journal_entries ce on ce.id = r.cancel_entry_id
    where r.status <> 'draft')
  select document_table, document_id, line_id, business_date as document_date,
    case when document_table = 'supplier_returns' then -1 else 1 end as sign, supplier_invoice_date, registered, composition, overseas, intra_state,
    gst_rate, taxable, cgst, sgst, igst, rcm_cgst, rcm_sgst, rcm_igst, credit_cgst, credit_sgst, credit_igst, credit_reason
  from base
  union all
  select document_table, document_id, line_id, cancel_date, case when document_table = 'supplier_returns' then 1 else -1 end, supplier_invoice_date,
    registered, composition, overseas, intra_state, gst_rate, taxable, cgst, sgst, igst, rcm_cgst, rcm_sgst, rcm_igst, credit_cgst, credit_sgst,
    credit_igst, credit_reason
  from base where status = 'cancelled' and cancel_date is not null`);
