// A buying document's number as its supplier knows it, and its party, for lib-accounts' parallel-month compare (RAD-167;
// ADR-001 §5's cross-module read). A bill's, an expense's and a supplier credit's are the supplier's own numbers. An
// expense paid at once has no party on its journal lines, so it's read here.
import { sql } from 'drizzle-orm';
import { text, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vBuyingDocumentRefs = radcore.view('v_buying_document_refs', {
  documentTable: text(),
  documentId: uuid(),
  number: text(),
  partyId: uuid(),
}).as(sql`select 'purchase_bills'::text as document_table, b.id as document_id, b.supplier_invoice_number as number, b.party_id
  from radcore.purchase_bills b where b.status <> 'draft'
  union all
  select 'expenses'::text, e.id, e.supplier_invoice_number, e.party_id from radcore.expenses e where e.status <> 'draft'
  union all
  select 'supplier_returns'::text, r.id, r.number, r.party_id from radcore.supplier_returns r where r.status <> 'draft'
  union all
  select 'supplier_credits'::text, c.id, c.note_number, c.party_id from radcore.supplier_credits c where c.status <> 'draft'`);
