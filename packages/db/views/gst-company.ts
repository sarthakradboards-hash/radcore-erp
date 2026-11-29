// The company's GSTIN, for GSTR-1's portal file (M5-05, RAD-163; ADR-010 §1): lib-accounts' company profile, read here
// by lib-gst, which never reads lib-accounts' tables.
import { sql } from 'drizzle-orm';
import { text } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vGstCompany = radcore.view('gst_company', {
  gstin: text(),
}).as(sql`select gstin from radcore.company`);
