// Each applied serial swap with the invoice and customer it belongs to, for lib-accounts' profit by bill (D-068; ADR-001 §5's
// cross-module read). Sales-owned. Read only under reports:read.
import { sql } from 'drizzle-orm';
import { text, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vUnitSwapBills = radcore.view('v_unit_swap_bills', {
  swapId: uuid(),
  invoiceId: uuid(),
  number: text(),
  partyId: uuid(),
}).as(sql`select s.id as swap_id, i.id as invoice_id, i.number, i.party_id
  from radcore.unit_swaps s join radcore.invoices i on i.id = s.invoice_id where s.applied_at is not null`);
