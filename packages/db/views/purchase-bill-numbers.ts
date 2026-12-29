// The suppliers' bill numbers our purchase bills hold, drafts included and cancelled ones left out, for lib-accounts'
// check of Vyapar's opening bills (the architect on RAD-166; ADR-008 §7's rule across both tables).
import { sql } from 'drizzle-orm';
import { date, text, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vPurchaseBillNumbers = radcore.view('v_purchase_bill_numbers', {
  partyId: uuid(),
  supplierInvoiceFy: date({ mode: 'string' }),
  supplierInvoiceKey: text(),
}).as(sql`select party_id, supplier_invoice_fy, supplier_invoice_key from radcore.purchase_bills where cancel_entry_id is null`);
