// lib-sales's price lists (M2-13, RAD-98; the architect on RAD-113 and RAD-114). SQL zone (ADR-002 §3): `sql` only as a
// CHECK's argument or a generated column.
import { and, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { boolean, check, date, index, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { parties } from '../accounts/tables.ts';
import { boundedText, id, percent, radcoreTable, unitPrice } from '../columns.ts';
import { roles } from '../platform/tables.ts';
import { items } from '../stock/tables.ts';

/** A price list; its prices are its versions'. Switched off, never deleted (ADR-005 §3, D-12). */
export const priceLists = radcoreTable('price_lists', {
  id: id(),
  name: boundedText({ max: 80 }).notNull(),
  nameKey: text().notNull().generatedAlwaysAs(sql`lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g')))`),
  active: boolean().notNull().default(true),
}, (t) => [uniqueIndex('ux_price_lists_name_key').on(t.nameKey)]);

/** A version of a list's prices (RAD-98). Approving a draft (RAD-38) puts it in force from that day and supersedes the
 * one before, which stays as history. A document is priced by the version in force on its business date. */
export const priceListVersions = radcoreTable('price_list_versions', {
  id: id(),
  priceListId: uuid().notNull().references(() => priceLists.id, { onDelete: 'restrict' }),
  taxInclusive: boolean().notNull(),
  inForceFrom: date({ mode: 'string' }),
  supersededFrom: date({ mode: 'string' }),
  // The dates, as #185's guards read them (ADR-005 §7b).
  status: text().notNull().default('draft'),
}, (t) => [
  index('ix_price_list_versions_list').on(t.priceListId),
  // Keyed on the dates, as an index's where can't name a value without `sql` (L1); the status CHECK holds them equal.
  uniqueIndex('ux_price_list_versions_draft').on(t.priceListId).where(isNull(t.inForceFrom)),
  // and() of two terms is never undefined.
  uniqueIndex('ux_price_list_versions_in_force').on(t.priceListId).where(and(isNotNull(t.inForceFrom), isNull(t.supersededFrom)) as SQL),
  check('ck_price_list_versions_superseded', sql`${t.supersededFrom} is null or (${t.inForceFrom} is not null and ${t.supersededFrom} >= ${t.inForceFrom})`),
  check('ck_price_list_versions_status', sql`${t.status} in ('draft', 'approved', 'superseded')
    and (${t.status} = 'draft') = (${t.inForceFrom} is null) and (${t.status} = 'superseded') = (${t.supersededFrom} is not null)`),
]);

/** One item's rate in a version (RC-008). */
export const priceListRates = radcoreTable('price_list_rates', {
  id: id(),
  versionId: uuid().notNull().references(() => priceListVersions.id, { onDelete: 'restrict' }),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  rate: unitPrice().notNull(),
}, (t) => [
  uniqueIndex('ux_price_list_rates_version_item').on(t.versionId, t.itemId),
  index('ix_price_list_rates_item').on(t.itemId),
]);

/** The most a role may take off a list price without approval (RAD-98); no row: `sales.discount_limit_default`. */
export const discountLimits = radcoreTable('discount_limits', {
  role: text().primaryKey().references(() => roles.key, { onDelete: 'cascade' }),
  maxPercent: percent().notNull(),
});

/** The price list a party is sold from, copied by a document when it's made (the architect on RAD-113); none:
 * `sales.default_price_list`. */
export const partyPriceLists = radcoreTable('party_price_lists', {
  partyId: uuid().primaryKey().references(() => parties.id, { onDelete: 'cascade' }),
  priceListId: uuid().notNull().references(() => priceLists.id, { onDelete: 'restrict' }),
}, (t) => [index('ix_party_price_lists_list').on(t.priceListId)]);

