// lib-service's catalog (ADR-011 §6, §11; W11, RAD-190): which stock items are spare parts and the models each fits,
// and each product type's checklist. A part's price is its price-list rate and its photo the item's own picture.
// SQL zone (ADR-002 §3): `sql` only as a CHECK's argument.
import { sql } from 'drizzle-orm';
import { boolean, check, index, primaryKey, smallint, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, radcoreTable } from '../columns.ts';
import { items } from '../stock/tables.ts';
import { productTypes, serviceModels } from './tables-setup.ts';

/** A stock item used as a spare part for one product type. Switched off, never deleted. */
export const serviceParts = radcoreTable('service_parts', {
  itemId: uuid().primaryKey().references(() => items.id, { onDelete: 'restrict' }),
  productTypeId: uuid().notNull().references(() => productTypes.id, { onDelete: 'restrict' }),
  warrantyMonths: smallint().notNull().default(0),
  active: boolean().notNull().default(true),
}, (t) => [
  index('ix_service_parts_product_type').on(t.productTypeId),
  check('ck_service_parts_warranty_months', sql`${t.warrantyMonths} between 0 and 120`),
]);

/** The models a part fits, rewritten with the part. None means every model of its type. */
export const servicePartFits = radcoreTable('service_part_fits', {
  partId: uuid().notNull().references(() => serviceParts.itemId, { onDelete: 'restrict' }),
  modelId: uuid().notNull().references(() => serviceModels.itemId, { onDelete: 'restrict' }),
}, (t) => [primaryKey({ columns: [t.partId, t.modelId] }), index('ix_service_part_fits_model').on(t.modelId)]);

/** A product type's checklist, 1 to 40 lines in order, rewritten whole. */
export const checklistItems = radcoreTable('checklist_items', {
  id: id(),
  productTypeId: uuid().notNull().references(() => productTypes.id, { onDelete: 'restrict' }),
  position: smallint().notNull(),
  text: boundedText({ max: 60 }).notNull(),
}, (t) => [
  index('ix_checklist_items_type').on(t.productTypeId, t.position),
  check('ck_checklist_items_position', sql`${t.position} between 1 and 40`),
]);
