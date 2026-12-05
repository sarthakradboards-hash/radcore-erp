// Document numbers (M2-04, RAD-87, ADR-006 §1 and §3, RC-206, RC-200): gap-free per series and financial year. A
// prefix change goes to `series_prefixes` with the year it starts (RAD-132, ADR-001 §8c); a year's counter keeps the
// prefix its first number took, so no issued number changes (the architect on #171, CA-44). The draw is a document's
// last step (ADR-006 §1), so the counter's row lock is held for the shortest time; a rollback gives the number back.
import { drawCounter, takeTurns } from '@radcore/db/platform';
import { financialYear } from '@radcore/lib-common';
import { z } from 'zod';
import type { Ctx } from './ctx.ts';
import { AppError } from './errors.ts';
import { MODULE_KEY } from './settings.ts';

/** A series' prefix: 1 to 4 capital letters or digits. */
const seriesPrefix = () => z.string().regex(/^[A-Z0-9]{1,4}$/, 'Use 1 to 4 capital letters or digits');
// Rule 46 allows a tax invoice 16 characters: a prefix of up to 4, "/26-27/" and 5 digits, so 5 is the default. A
// series no rule bounds takes more: the journal numbers nearly every document's entry (the architect on #171).
const DIGITS = 5;

/** One numbering series: its key (`<module>.<name>`), label, declared prefix, and digits. A series that isn't `yearly`
 * (ADR-011 §3, the Service No) never resets: one counter under the year key `all`, printed as prefix and number, its
 * prefix fixed. Only a `settable` one takes an admin's next number. */
export type Series = Readonly<{ key: string; label: string; prefix: string; digits: number; max: number; yearly: boolean; settable: boolean }>;

/** The year key of a series that never resets (`number_counters.financial_year`). */
export const ALL_YEARS = 'all';

// Every series declared in this process, by key: the tools test checks apps/api composes each one (ADR-001 §8c).
const declared = new Set<string>();

/** Declares a series. Throws at load time on a bad key, prefix, label or digit count. */
export function defineSeries(key: string, prefix: string, { digits = DIGITS, label, yearly = true, settable = false }:
  { digits?: number; label: string; yearly?: boolean; settable?: boolean }): Series {
  if (!MODULE_KEY.test(key)) throw new TypeError(`Series key "${key}" must be <module>.<name> in lower case`);
  const least = yearly ? 4 : 3;
  if (!Number.isInteger(digits) || digits < least || digits > 9) throw new TypeError(`Series ${key}: ${least} to 9 digits`);
  if (label.trim() === '') throw new TypeError(`Series ${key} needs a label`);
  // A yearly series' jump would break its consecutive numbering (Rule 46), so only one that never resets is settable.
  if (settable && yearly) throw new TypeError(`Series ${key}: only a series that isn't yearly is settable`);
  // Padding is the least a number prints: one that never resets grows past it (S999, S1000) up to 9 digits.
  const max = 10 ** (yearly ? digits : 9) - 1;
  const series: Series = Object.freeze({ key, label, prefix: seriesPrefix().parse(prefix), digits, max, yearly, settable });
  declared.add(key);
  return series;
}

/** The keys of every series declared so far in this process (for the composition test). */
export const declaredSeriesKeys = (): readonly string[] => [...declared].toSorted();

/** A number as it prints: prefix, the year's short label and the zero-padded count, such as "JV/26-27/00042"; a
 * series that isn't yearly, prefix and count only, such as "S1043". */
export const formatNumber = (series: Series, prefix: string, year: string, n: number) => series.yearly
  ? `${prefix}/${year.slice(2)}/${String(n).padStart(series.digits, '0')}` : `${prefix}${String(n).padStart(series.digits, '0')}`;

// ADR-006 §1 step 6 (the architect on RAD-115): every save draws its series in one order, so two saves never wait on
// each other the opposite way round: the quote's and order's (every flow draws them before posting), the journal, then
// the rest by key. The turn is an advisory lock, not the counter's row, which a year's first number creates.
const FIRST = ['sales.quote', 'sales.order', 'accounts.journal'];
const rank = (key: string) => (FIRST.includes(key) ? FIRST.indexOf(key) : FIRST.length);
export const turnOf = (key: string) => `numbering.${key}`;

/** Series keys in the one order every save takes them, each once. */
export const seriesOrder = (keys: readonly string[]): string[] =>
  [...new Set(keys)].toSorted((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));

/**
 * Takes the turns of every series a save posting several documents will draw (the quick bill; a credit note with a
 * counter refund, RAD-114), after its other locks and before its first document posts. A single document needs none.
 */
export async function holdSeries(ctx: Ctx, series: readonly Series[]): Promise<void> {
  await takeTurns(ctx.tx, seriesOrder(series.map((s) => s.key)).map(turnOf));
}

/** One named turn, for work with no row to lock yet (two webhooks about one outside order): taken straight after the period, and
 * before any row, so whoever holds it never waits on an earlier class (ADR-006 §1). */
export async function holdTurn(ctx: Ctx, key: string): Promise<void> {
  await takeTurns(ctx.tx, [key]);
}

/** The series' next number for `businessDate`'s financial year, in one query; its row stays locked to the end. */
export async function nextNumber(ctx: Ctx, series: Series, businessDate: string): Promise<string> {
  const year = series.yearly ? financialYear(businessDate).label : ALL_YEARS;
  // The series' turn first (step 6), in the same statement; the trigger picks the prefix and counts (0038, RAD-132).
  const row = await drawCounter(ctx.tx, { turn: turnOf(series.key), series: series.key, financialYear: year, prefix: series.prefix });
  if (row === undefined) throw new Error(`${series.key}: no number was drawn`);
  if (row.last > series.max) {
    throw new AppError('series_full', `The ${series.key} numbers have run out. Ask an admin to start a new series`);
  }
  return formatNumber(series, row.prefix, year, row.last);
}
