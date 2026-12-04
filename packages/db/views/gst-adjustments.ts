// A month's 3B adjustments (M5-06, RAD-155; ADR-010 §6), for lib-gst's 3B builder (§1).
import { sql } from 'drizzle-orm';
import { date, numeric, text } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vGstAdjustments = radcore.view('gst_month_adjustments', {
  month: date({ mode: 'string' }),
  kind: text(),
  igst: numeric(),
  cgst: numeric(),
  sgst: numeric(),
  cess: numeric(),
}).as(sql`select month, kind, igst, cgst, sgst, cess from radcore.gst_adjustments`);
