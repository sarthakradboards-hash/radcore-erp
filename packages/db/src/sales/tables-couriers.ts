// lib-sales's courier details on deliveries (RAD-244).
import { uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, radcoreTable } from '../columns.ts';
import { deliveries } from './tables.ts';

/** Where a delivery's goods are, one row a delivery. Not part of the posted document (ADR-005 §7b), so no posted-document
 * guard: it stays editable until the delivery is cancelled, and the audit keeps each change. */
export const deliveryCouriers = radcoreTable('delivery_couriers', {
  id: id(),
  deliveryId: uuid().notNull().references(() => deliveries.id, { onDelete: 'cascade' }),
  courier: boundedText({ max: 80 }).notNull(),
  trackingNumber: boundedText({ max: 60 }),
}, (t) => [uniqueIndex('ux_delivery_couriers_delivery').on(t.deliveryId)]);
