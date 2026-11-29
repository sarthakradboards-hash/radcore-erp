// Bills and expenses whose input credit was claimed, with what's still unpaid (M5-06, RAD-155; ADR-010 §10; CA-12):
// 3B's screen lists those unpaid for 180 days from the supplier's invoice date (Rule 37), for the CA's monthly check of Rule 37 (a reversal is then a 4(B)(2) row).
// lib-gst reads it here (§1): the documents' own tables and v_document_paid are other modules'.
import { sql } from 'drizzle-orm';
import { date, numeric, text, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vGstUnpaidCredit = radcore.view('gst_unpaid_credit', {
  documentTable: text(),
  documentId: uuid(),
  number: text(),
  businessDate: date({ mode: 'string' }),
  invoiceDate: date({ mode: 'string' }),
  partyId: uuid(),
  partyName: text(),
  total: numeric(),
  paid: numeric(),
  credit: numeric(),
}).as(sql`with claimed as (select document_table, document_id, sum(coalesce(credit_cgst, 0) + coalesce(credit_sgst, 0) + coalesce(credit_igst, 0)) as credit
    from radcore.gst_inward_lines where sign = 1 and document_table in ('purchase_bills', 'expenses') group by document_table, document_id),
  docs as (select 'purchase_bills' as document_table, id, number, business_date, supplier_invoice_date, party_id, total from radcore.purchase_bills where status = 'posted'
    union all
    select 'expenses', id, number, business_date, supplier_invoice_date, party_id, total from radcore.expenses where status = 'posted' and party_id is not null)
  select d.document_table, d.id as document_id, d.number, d.business_date, d.supplier_invoice_date as invoice_date, d.party_id, pa.name as party_name, d.total, coalesce(p.paid, 0) as paid,
    c.credit
  from docs d join claimed c on c.document_table = d.document_table and c.document_id = d.id and c.credit > 0
    join radcore.parties pa on pa.id = d.party_id
    left join radcore.v_document_paid p on p.document_table = d.document_table and p.document_id = d.id
  where d.total - coalesce(p.paid, 0) > 0`);
