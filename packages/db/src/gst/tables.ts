// lib-gst's tables (ADR-001 §3, §5). SQL zone (ADR-002 §3): `sql` only as a CHECK's argument.
import { sql } from 'drizzle-orm';
import { boolean, check, date, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { boundedText, id, percent, radcoreTable } from '../columns.ts';

/** GST rates by date (M2-12, RAD-91; RC-115), each naming its notification. The rate is the whole GST (IGST). gstRateFor
 * picks the newest start in force, a longer code breaking a tie. Never deleted: a wrong row is corrected in place. */
export const gstRates = radcoreTable('gst_rates', {
  id: id(),
  hsn: text().notNull(),
  effectiveFrom: date({ mode: 'string' }).notNull(),
  rate: percent().notNull(),
  source: boundedText({ max: 200 }).notNull(),
  note: boundedText({ max: 500 }),
  // ADR-010 §2, CA-07, RAD-154: a 0% supply is GSTR-1's Table 8, never a sale at 0%. Zero-rated (exports): D-10.
  supplyKind: text().$type<'taxable' | 'nil' | 'exempt' | 'non_gst'>().notNull().default('taxable'),
}, (t) => [
  uniqueIndex('ux_gst_rates_hsn_from').on(t.hsn, t.effectiveFrom),
  check('ck_gst_rates_hsn', sql`${t.hsn} ~ '^[0-9]{2}([0-9]{2}){0,3}$'`),
  check('ck_gst_rates_supply_kind', sql`${t.supplyKind} in ('taxable', 'nil', 'exempt', 'non_gst') and (${t.supplyKind} = 'taxable') = (${t.rate} > 0)`),
]);

/** Reverse-charge rules by date (M5-03, RAD-153; ADR-010 §4; RC-057, CA-04, CA-06): a purchase line whose SAC or HSN
 * starts with the prefix, from such a supplier, is reverse charge until withdrawn. CA confirmation: D-08. Never deleted. */
export const rcmRules = radcoreTable('rcm_rules', {
  id: id(),
  prefix: text().notNull(),
  supplier: text().notNull(),
  effectiveFrom: date({ mode: 'string' }).notNull(),
  source: boundedText({ max: 200 }).notNull(),
  note: boundedText({ max: 500 }),
  confirmed: boolean().notNull().default(false),
  // A wrong rule is withdrawn, and the right one added beside it (auditor-2 on #431).
  withdrawnFrom: date({ mode: 'string' }),
}, (t) => [
  check('ck_rcm_rules_withdrawn', sql`${t.withdrawnFrom} is null or ${t.withdrawnFrom} > ${t.effectiveFrom}`),
  uniqueIndex('ux_rcm_rules_prefix_supplier_from').on(t.prefix, t.supplier, t.effectiveFrom),
  check('ck_rcm_rules_prefix', sql`${t.prefix} ~ '^[0-9]{2,8}$'`),
  check('ck_rcm_rules_supplier', sql`${t.supplier} in ('unregistered', 'any', 'not_body_corporate')`),
]);
