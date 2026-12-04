// GSTR-1 Table 9A's amendments (M5-04, RAD-154; ADR-010 §3, §5, §1).
import { sql } from 'drizzle-orm';
import { date, integer, text, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vGstInvoiceAmendments = radcore.view('gst_invoice_amendments', {
  invoiceId: uuid(),
  amendmentNo: integer(),
  businessDate: date({ mode: 'string' }),
  oldGstin: text(),
  newGstin: text(),
}).as(sql`select invoice_id, amendment_no, business_date, old_gstin, new_gstin from radcore.invoice_amendments`);
