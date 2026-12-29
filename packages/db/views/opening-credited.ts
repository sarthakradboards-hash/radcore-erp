// What posted credit notes have taken off each opening invoice's rate line (RAD-166), for lib-accounts' read of the
// document (ADR-001 §5's cross-module read). Sales-owned.
import { sql } from 'drizzle-orm';
import { numeric, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vOpeningCredited = radcore.view('v_opening_credited', {
  lineId: uuid(),
  taxable: numeric(),
  tax: numeric(),
}).as(sql`select l.opening_invoice_line_id as line_id, sum(l.taxable) as taxable, sum(l.cgst + l.sgst + l.igst) as tax
  from radcore.credit_note_lines l join radcore.credit_notes n on n.id = l.credit_note_id and n.status = 'posted'
  where l.opening_invoice_line_id is not null group by l.opening_invoice_line_id`);
