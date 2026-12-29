// lib-sales's held quick bills (M3-11, RAD-115; the architect's ruling on "hold, then complete").
import { date, index, json, uuid } from 'drizzle-orm/pg-core';
import { createdMoment, radcoreTable } from '../columns.ts';
import { locations } from '../stock/tables.ts';
import { salesOrders } from './tables.ts';

/** A quick bill held for an override: its planned payments (the card isn't charged yet) and picks. Completing it takes
 * these, never new ones, so what was approved is what's sold. */
export const quickBillHolds = radcoreTable('quick_bill_holds', {
  orderId: uuid().primaryKey().references(() => salesOrders.id, { onDelete: 'cascade' }),
  locationId: uuid().notNull().references(() => locations.id, { onDelete: 'restrict' }),
  payments: json().notNull(),
  picks: json().notNull(),
  // The courier and due date asked for with it (RAD-255), used when it completes.
  courier: json(),
  dueDate: date({ mode: 'string' }),
  createdAt: createdMoment(),
}, (t) => [index('ix_quick_bill_holds_location').on(t.locationId)]);
