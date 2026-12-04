// PLACEHOLDER until W1 (RAD-180) lands its own: product_types and service_models as proposed to W1 (ADR-011 §11).
import { sql } from 'drizzle-orm';
import { boolean, check, index, smallint, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, radcoreTable } from '../columns.ts';
import { items } from '../stock/tables.ts';

export const productTypes = radcoreTable('product_types', {
  id: id(),
  name: boundedText({ max: 60 }).notNull(),
  active: boolean().notNull().default(true),
  nameKey: text().notNull().generatedAlwaysAs(sql`lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g')))`),
}, (t) => [uniqueIndex('ux_product_types_name_key').on(t.nameKey)]);

export const serviceModels = radcoreTable('service_models', {
  itemId: uuid().primaryKey().references(() => items.id, { onDelete: 'restrict' }),
  productTypeId: uuid().references(() => productTypes.id, { onDelete: 'restrict' }),
  warrantyMonths: smallint().notNull().default(0),
}, (t) => [
  index('ix_service_models_product_type').on(t.productTypeId),
  check('ck_service_models_warranty_months', sql`${t.warrantyMonths} between 0 and 120`),
]);
