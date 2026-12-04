// lib-sales's vehicle bookings (M3-13, RAD-117; ADR-007 §5, the architect's rulings on RAD-117). SQL zone (ADR-002 §3):
// `sql` only as a CHECK's argument.
import { isNull, sql } from 'drizzle-orm';
import { boolean, check, date, index, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, radcoreTable } from '../columns.ts';
import { leads } from '../crm/tables.ts';
import { files } from '../platform/tables.ts';
import { items } from '../stock/tables.ts';
import { salesOrderLines, salesOrders } from './tables.ts';

/** A booking: a confirmed order line of one serialised unit, promised to the line (a `reserved` event) until the line is
 * done (RC-122). Its advance is the receipts `held_for` it, read live (the architect). Cancelling says what becomes of
 * what's left (ADR-007 §5, RC-127). Its lead is converted while a booking of it is live. */
export const vehicleBookings = radcoreTable('vehicle_bookings', {
  id: id(),
  // Drawn last (ADR-006 §1), in the booking's transaction: set on every committed row.
  number: text().unique(),
  orderId: uuid().notNull().references(() => salesOrders.id, { onDelete: 'restrict' }),
  orderLineId: uuid().notNull().references(() => salesOrderLines.id, { onDelete: 'restrict' }),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  serialNo: boundedText({ max: 60 }).notNull(),
  leadId: uuid().references(() => leads.id, { onDelete: 'restrict' }),
  businessDate: date({ mode: 'string' }).notNull(),
  status: text().notNull().default('booked'),
  cancelReason: boundedText({ max: 500 }),
  // Null while it's live: the partial unique index's key.
  cancelledOn: date({ mode: 'string' }),
  // The delivery checklist (RC-208). The invoice never waits for it (CGST s.31, the architect): it's flagged instead.
  checklistInspected: boolean().notNull().default(false),
  checklistBriefed: boolean().notNull().default(false),
  checklistWarranty: boolean().notNull().default(false),
  checklistPhotoId: uuid().references(() => files.id, { onDelete: 'restrict' }),
  checklistNoteId: uuid().references(() => files.id, { onDelete: 'restrict' }),
}, (t) => [
  uniqueIndex('ux_vehicle_bookings_live_line').on(t.orderLineId).where(isNull(t.cancelledOn)),
  index('ix_vehicle_bookings_order').on(t.orderId),
  index('ix_vehicle_bookings_item').on(t.itemId),
  index('ix_vehicle_bookings_lead').on(t.leadId),
  index('ix_vehicle_bookings_checklist_photo').on(t.checklistPhotoId),
  index('ix_vehicle_bookings_checklist_note').on(t.checklistNoteId),
  check('ck_vehicle_bookings_status', sql`${t.status} in ('booked', 'delivered', 'cancelled')`),
  check('ck_vehicle_bookings_cancelled', sql`(${t.status} = 'cancelled') = (${t.cancelReason} is not null) and (${t.status} = 'cancelled') = (${t.cancelledOn} is not null)`),
  check('ck_vehicle_bookings_serial', sql`${t.serialNo} ~ '^[ -~]*[!-~][ -~]*$'`),
]);

/** A test ride (M3-13, RAD-117; the architect's rulings): records, not locks, so nothing stops two at once. Scoped by
 * who scheduled it, as bookings are. */
export const testRides = radcoreTable('test_rides', {
  id: id(),
  leadId: uuid().notNull().references(() => leads.id, { onDelete: 'restrict' }),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  serialNo: boundedText({ max: 60 }).notNull(),
  scheduledAt: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
  doneAt: timestamp({ withTimezone: true, mode: 'string' }),
  outcome: text(),
  note: boundedText({ max: 2000 }),
}, (t) => [
  index('ix_test_rides_lead').on(t.leadId),
  index('ix_test_rides_item').on(t.itemId, t.scheduledAt),
  check('ck_test_rides_outcome', sql`${t.outcome} in ('liked', 'not_interested', 'wants_another', 'no_show', 'cancelled')`),
  check('ck_test_rides_done', sql`(${t.doneAt} is null) = (${t.outcome} is null)`),
  check('ck_test_rides_serial', sql`${t.serialNo} ~ '^[ -~]*[!-~][ -~]*$'`),
]);
