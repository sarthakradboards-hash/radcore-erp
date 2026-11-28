// GSTR-1 Table 9A's amendments (M5-04, RAD-154; ADR-010 §3, §5): each filed invoice's buyer GSTIN corrected, by its
// number per invoice and the day it was made, which is the month 9A reports it in. lib-gst reads it here, never
// lib-sales's table (§1), and the invoice's own lines through gst_outward_lines.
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
