// Vyapar's open documents as one list (M5-17, RAD-166): the screens' reads, the party statement's numbers, and the
// ageing's own dates (Vyapar's, not the opening entry's).
import { sql } from 'drizzle-orm';
import { date, numeric, text, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vOpeningDocuments = radcore.view('v_opening_documents', {
  documentTable: text(),
  documentId: uuid(),
  type: text(),
  partyId: uuid(),
  number: text(),
  documentDate: date({ mode: 'string' }),
  dueDate: date({ mode: 'string' }),
  placeOfSupply: text(),
  amount: numeric(),
}).as(sql`select 'opening_invoices'::text as document_table, id as document_id, 'invoice'::text as type, party_id, number,
    document_date, due_date, place_of_supply, total as amount from radcore.opening_invoices
  union all
  select 'opening_bills', id, 'bill', party_id, number, document_date, due_date, place_of_supply, total from radcore.opening_bills
  union all
  select 'opening_receipts', id, 'receipt', party_id, number, document_date, null::date, null::text, total from radcore.opening_receipts
  union all
  select 'opening_payments', id, 'payment', party_id, number, document_date, null::date, null::text, total from radcore.opening_payments`);
