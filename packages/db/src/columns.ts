// Column helpers and the table wrapper every table is declared with (ADR-005 §1, §3 to §5). SQL zone (ADR-002 §3):
// `sql` appears only as a CHECK's, a default's or a generated column's argument.
import { sql } from 'drizzle-orm';
import type { BuildExtraConfigColumns } from 'drizzle-orm';
import { boolean, check, customType, date, index, numeric, pgSchema, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { AnyPgColumn, ExtraConfigColumn, PgColumnBuilderBase, PgTableExtraConfigValue } from 'drizzle-orm/pg-core';

/** The one schema every table and view lives in (ADR-005 §7c); the trigger functions' search_path names it. */
export const radcore = pgSchema('radcore');

// A helper column's CHECK, read back by radcoreTable: Drizzle 0.45's check() is table-level.
type Rule = { op: 'min0' | 'gt0' | 'notNaN' } | { op: 'between' | 'length'; max: number };
const rules = new WeakMap<object, Rule>();
const withRule = <T extends object>(builder: T, rule: Rule): T => {
  rules.set(builder, rule);
  return builder;
};

/** Rupees, `numeric(18,2)`: `>= 0`, or any sign with `{ signed: true }`. */
export const money = (o: { signed?: boolean } = {}) =>
  withRule(numeric({ precision: 18, scale: 2 }), { op: o.signed ? 'notNaN' : 'min0' });
/** An amount in the document's own currency (RC-009). */
export const foreignMoney = () => withRule(numeric({ precision: 18, scale: 4 }), { op: 'min0' });
/** A rate per unit, stored exactly (RC-008). */
export const unitPrice = () => withRule(numeric({ precision: 18, scale: 6 }), { op: 'min0' });
/** A quantity: `> 0` on a document line (`line`), `>= 0` elsewhere, or either sign (`signed`, RAD-141). */
export const qty = (o: { line?: boolean; signed?: boolean } = {}) =>
  withRule(numeric({ precision: 18, scale: 3 }), { op: o.signed ? 'notNaN' : o.line ? 'gt0' : 'min0' });
/** A percent, `between 0 and 100`, or up to `max` where the law allows more (a cess rate). */
export const percent = (o: { max?: number } = {}) =>
  withRule(numeric({ precision: 9, scale: 6 }), { op: 'between', max: o.max ?? 100 });
/** An exchange rate, `> 0`. */
export const fxRate = () => withRule(numeric({ precision: 18, scale: 8 }), { op: 'gt0' });
/** Text a person types: at most `max` characters (200 by default). */
export const boundedText = (o: { max?: number } = {}) => withRule(text(), { op: 'length', max: o.max ?? 200 });
export const id = () => uuid().primaryKey().defaultRandom();
/** jsonb read once: drizzle's jsonb() re-parses node-pg's value, so "2024" came back as 2024 (RAD-98). */
export const json = customType<{ data: unknown; driverData: unknown }>({ dataType: () => 'jsonb', toDriver: (v) => JSON.stringify(v) });

/** A ledger row's business date, when it was posted, and its financial year, one the company opened (ADR-005 §6, RC-111). */
export const ledgerDates = () => ({
  businessDate: date({ mode: 'string' }).notNull(),
  postedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  fyStart: date({ mode: 'string' }).notNull()
    .generatedAlwaysAs(sql`make_date(extract(year from business_date)::int - (extract(month from business_date) < 4)::int, 4, 1)`),
});

/** A document's frozen tax: worked out on read while a draft, stored when it's sent, placed or posted (RAD-112). */
export const frozenTotals = () => ({ placeOfSupply: text(), taxable: money(), cgst: money(), sgst: money(), igst: money(),
  roundOff: money({ signed: true }), total: money() });
export const frozenLine = () => ({ gstRate: percent(), gstRateSource: boundedText({ max: 200 }), taxable: money(), cgst: money(),
  sgst: money(), igst: money(), lineTotal: money() });

// Which column says a document is cancelled, and its posted CHECK: its entry unless nothing it posts has value
// (default), always (`withEntry`), or the table's own (`own`).
type Posting = { cancelled: 'cancelledAt' | 'cancelEntryId'; posted?: 'withEntry' | 'own' };
const postings = new WeakMap<object, Posting>();
/** A posted document's entry and how it was undone; radcoreTable adds its CHECKs and indexes (postingExtras). */
export const postingColumns = (entry: () => AnyPgColumn, posting: Posting) => {
  const postedEntryId = uuid().references(entry, { onDelete: 'restrict' });
  postings.set(postedEntryId, posting);
  return {
    postedEntryId,
    cancelledAt: timestamp({ withTimezone: true }),
    cancelledBy: text(),
    cancelReason: boundedText({ max: 500 }),
    cancelEntryId: uuid().references(entry, { onDelete: 'restrict' }),
  };
};
type PostedColumns = Record<'status' | 'number' | 'postedEntryId' | 'cancelledAt' | 'cancelEntryId', ExtraConfigColumn>;
// Draft → posted → cancelled (#185's guards): posted, it has its number (and its entry, as Posting says).
function postingExtras(name: string, columns: Record<string, PgColumnBuilderBase>, t: PostedColumns) {
  const p = Object.values(columns).map((builder) => postings.get(builder)).find((posting) => posting !== undefined);
  if (p === undefined) return [];
  return [
    check(`ck_${name}_status`, sql`${t.status} in ('draft', 'posted', 'cancelled')`),
    ...p.posted === 'own' ? [] : [p.posted === 'withEntry'
      ? check(`ck_${name}_posted`, sql`(${t.status} = 'draft') = (${t.number} is null) and (${t.status} = 'draft') = (${t.postedEntryId} is null)`)
      : check(`ck_${name}_posted`, sql`(${t.status} = 'draft') = (${t.number} is null) and (${t.status} <> 'draft' or ${t.postedEntryId} is null)`)],
    check(`ck_${name}_cancelled`, sql`(${t.status} = 'cancelled') = (${t[p.cancelled]} is not null)`),
    index(`ix_${name}_posted_entry`).on(t.postedEntryId),
    index(`ix_${name}_cancel_entry`).on(t.cancelEntryId),
  ];
}

// The principal from the request context: a write with none fails on NOT NULL rather than be recorded as nobody.
const principal = () => text().notNull().default(sql`nullif(current_setting('app.principal', true), '')`);
const audit = () => ({
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  createdBy: principal(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedBy: principal(),
});
type Audit = ReturnType<typeof audit>;

/** `created_at` read as PostgreSQL's text, so a list's page key keeps its microseconds (momentKey). */
const moments = new WeakSet<object>();
export const createdMoment = () => {
  const builder = timestamp({ withTimezone: true, mode: 'string' }).notNull().defaultNow();
  moments.add(builder);
  return builder;
};

// The database's guard counts the audit columns but not their type or default, so only createdMoment() may restate
// one (auditor-2 on #316).
function restatedOnlyAsMoment<T extends Record<string, PgColumnBuilderBase>>(name: string, columns: T): T {
  for (const key of Object.keys(audit())) {
    const builder = columns[key];
    if (builder !== undefined && !(key === 'createdAt' && moments.has(builder))) {
      throw new Error(`${name}: ${key} is an audit column; only createdAt may be restated, as createdMoment()`);
    }
  }
  return columns;
}

// drizzle-orm's own snake_case rule (its casing.ts), so `ck_<table>_<column>` names the column Drizzle writes.
const snake = (key: string) =>
  (key.replace(/['’]/g, '').match(/[\da-z]+|[A-Z]+(?![a-z])|[A-Z][\da-z]+/g) ?? []).map((w) => w.toLowerCase()).join('_');

/** Every table: the audit columns (ADR-005 §5) and each helper column's CHECK, `ck_<table>_<column>` (§1), which also
 * refuses 'NaN' (`>= 0` lets it through). */
export const radcoreTable = <TName extends string, TColumns extends Record<string, PgColumnBuilderBase>>(
  name: TName,
  columns: TColumns,
  extras?: (t: BuildExtraConfigColumns<TName, Omit<Audit, keyof TColumns> & TColumns, 'pg'>) => PgTableExtraConfigValue[],
) => radcore.table(name, { ...audit(), ...restatedOnlyAsMoment(name, columns) } as Omit<Audit, keyof TColumns> & TColumns, (t) => [
  ...Object.entries(columns).flatMap(([key, builder]) => {
    const rule = rules.get(builder);
    const c = t[key as keyof typeof t];
    const ck = `ck_${name}_${snake(key)}`;
    switch (rule?.op) {
      case 'min0': return [check(ck, sql`${c} >= 0 and ${c} <> 'NaN'`)];
      case 'gt0': return [check(ck, sql`${c} > 0 and ${c} <> 'NaN'`)];
      case 'notNaN': return [check(ck, sql`${c} <> 'NaN'`)];
      case 'between': return [check(ck, sql`${c} between 0 and ${rule.max} and ${c} <> 'NaN'`.inlineParams())];
      case 'length': return [check(ck, sql`char_length(${c}) <= ${rule.max}`.inlineParams())];
      default: return [];
    }
  }),
  ...postingExtras(name, columns, t as unknown as PostedColumns),
  ...(extras?.(t) ?? []),
]);

/** A list people edit (ADR-005 §4). `code_key` drops case, underscores and a trailing `s`, so `store` and `stores` can't
 * both exist (RC-044); `label_key` drops case and folds whitespace. */
export const lookupTable = <TName extends string, TColumns extends Record<string, PgColumnBuilderBase>>(
  name: TName,
  columns: TColumns = {} as TColumns,
) => radcoreTable(name, {
  code: text().primaryKey(),
  label: boundedText().notNull(),
  active: boolean().notNull().default(true),
  codeKey: text().notNull().generatedAlwaysAs(sql`regexp_replace(replace(lower(code), '_', ''), 's$', '')`),
  labelKey: text().notNull().generatedAlwaysAs(sql`lower(btrim(regexp_replace(label, '[[:space:]]+', ' ', 'g')))`),
  ...columns,
}, (t) => [
  check(`ck_${name}_code`, sql`${t.code} ~ '^[a-z][a-z0-9_]*$'`),
  uniqueIndex(`ux_${name}_code_key`).on(t.codeKey),
  uniqueIndex(`ux_${name}_label_key`).on(t.labelKey),
]);

/** A trigram index for lists.ts's searchWords (ILIKE '%…%', RC-160); pg_trgm lives in radcore_ext (ADR-005 §7c). */
export const trigramIndex = (name: string, column: ExtraConfigColumn) =>
  index(name).using('gin', column.op('radcore_ext.gin_trgm_ops'));

/** A section heading or a note between a document's item lines (RAD-228): no item, quantity or amount, so no total, tax,
 * stock or book reads it. It sits after item line `afterLine` (0: before the first), `seq` ordering those at one place. */
export const textColumns = () => ({ id: id(), afterLine: smallint().notNull(), seq: smallint().notNull(), kind: text().notNull(), text: text().notNull() });
export const textChecks = (table: string, t: { afterLine: AnyPgColumn; seq: AnyPgColumn; kind: AnyPgColumn; text: AnyPgColumn }) => [
  check(`ck_${table}_kind`, sql`${t.kind} in ('section', 'note') and char_length(${t.text}) between 1 and case ${t.kind} when 'section' then 100 else 500 end`),
  check(`ck_${table}_place`, sql`${t.afterLine} >= 0 and ${t.seq} >= 0`),
];
