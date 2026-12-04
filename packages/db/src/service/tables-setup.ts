// lib-service's setup tables (ADR-011 §4, §11; RAD-190, built on by W1's intake): the product types the workshop repairs
// and the models it takes in. SQL zone (ADR-002 §3): `sql` only as a CHECK's argument or a generated column.
import { sql } from 'drizzle-orm';
import { boolean, check, index, smallint, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, radcoreTable } from '../columns.ts';
import { items } from '../stock/tables.ts';

/** A kind of vehicle the workshop repairs (a unicycle, a scooter): its parts, checklist and technicians are by type. */
export const productTypes = radcoreTable('product_types', {
  id: id(),
  name: boundedText({ max: 80 }).notNull(),
  active: boolean().notNull().default(true),
  nameKey: text().notNull().generatedAlwaysAs(sql`lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g')))`),
}, (t) => [uniqueIndex('ux_product_types_name_key').on(t.nameKey)]);

/** A model the workshop takes in: an item, its type (none: asked at intake) and its warranty from the sale date. */
export const serviceModels = radcoreTable('service_models', {
  itemId: uuid().primaryKey().references(() => items.id, { onDelete: 'restrict' }),
  productTypeId: uuid().references(() => productTypes.id, { onDelete: 'restrict' }),
  warrantyMonths: smallint().notNull().default(0),
}, (t) => [
  index('ix_service_models_product_type').on(t.productTypeId),
  check('ck_service_models_warranty_months', sql`${t.warrantyMonths} between 0 and 120`),
]);
