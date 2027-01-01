// lib-sales's rows beside posted documents: a delivery's courier details (RAD-244), an invoice's email (RAD-263).
import { date, index, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { journalEntries } from '../accounts/tables.ts';
import { boundedText, id, radcoreTable } from '../columns.ts';
import { deliveries, deliveryLines, invoices } from './tables.ts';

/** Where a delivery's goods are, one row a delivery. Not part of the posted document (ADR-005 §7b), so no posted-document
 * guard: it stays editable until the delivery is cancelled, and the audit keeps each change. */
export const deliveryCouriers = radcoreTable('delivery_couriers', {
  id: id(),
  deliveryId: uuid().notNull().references(() => deliveries.id, { onDelete: 'cascade' }),
  courier: boundedText({ max: 80 }).notNull(),
  trackingNumber: boundedText({ max: 60 }),
  // The day it reached the customer (D-058), once posted; none while it's on its way.
  deliveredOn: date({ mode: 'string' }),
}, (t) => [uniqueIndex('ux_delivery_couriers_delivery').on(t.deliveryId)]);

/** The last email of an invoice, one row an invoice: a posted invoice doesn't change, so it sits beside it. `linkId` is the link
 * the job made for the try now under way, never its token. */
export const invoiceEmails = radcoreTable('invoice_emails', {
  id: id(),
  invoiceId: uuid().notNull().references(() => invoices.id, { onDelete: 'cascade' }),
  queuedAt: timestamp({ withTimezone: true }).notNull(),
  linkId: uuid(),
  emailedAt: timestamp({ withTimezone: true }),
  emailedBy: text(),
}, (t) => [uniqueIndex('ux_invoice_emails_invoice').on(t.invoiceId)]);

/** A serial put right after the sale (D-068), asked for and then approved; it counts once `appliedAt` is set. The posted
 * delivery line's picks are never rewritten: readers apply these. The app writes a row once, then only its applying. */
export const unitSwaps = radcoreTable('unit_swaps', {
  id: id(),
  deliveryLineId: uuid().notNull().references(() => deliveryLines.id, { onDelete: 'restrict' }),
  invoiceId: uuid().notNull().references(() => invoices.id, { onDelete: 'restrict' }),
  serialOut: boundedText({ max: 60 }).notNull(),
  serialIn: boundedText({ max: 60 }).notNull(),
  batchOutId: uuid(),
  batchInId: uuid(),
  reason: boundedText({ max: 500 }).notNull(),
  appliedAt: timestamp({ withTimezone: true }),
  appliedOn: date({ mode: 'string' }),
  postedEntryId: uuid().references(() => journalEntries.id, { onDelete: 'restrict' }),
}, (t) => [index('ix_unit_swaps_delivery_line').on(t.deliveryLineId), index('ix_unit_swaps_invoice').on(t.invoiceId),
  index('ix_unit_swaps_entry').on(t.postedEntryId)]);
