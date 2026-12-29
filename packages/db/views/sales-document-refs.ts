// A sales document's number and date, for lib-accounts' party statement (RAD-119; ADR-001 §5's cross-module read).
// Sales-owned: each numbered sales document adds its rows here. Read only under receivables:read.
import { sql } from 'drizzle-orm';
import { date, text, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vSalesDocumentRefs = radcore.view('v_sales_document_refs', {
  documentTable: text(),
  documentId: uuid(),
  number: text(),
  businessDate: date({ mode: 'string' }),
  // Its own due date (RAD-255), when it has one.
  dueDate: date({ mode: 'string' }),
}).as(sql`select 'invoices'::text as document_table, i.id as document_id, i.number, i.business_date, i.due_date
  from radcore.invoices i where i.status <> 'draft'
  union all
  select 'credit_notes'::text, c.id, c.number, c.business_date, null::date from radcore.credit_notes c where c.status <> 'draft'
  union all
  select o.document_table, o.document_id, o.number, o.document_date, o.due_date from radcore.v_opening_documents o`);
