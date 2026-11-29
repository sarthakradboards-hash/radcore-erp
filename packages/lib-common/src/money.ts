// Money and numbers (M1-01). One set of functions for the API, the worker and the web app (RC-215).
// On the wire every amount, rate and quantity is a decimal string (ADR-001 §7a). Arithmetic is decimal.js, never
// a JavaScript number; display is Intl en-IN, which formats a numeric string exactly.
//
// Rounding rules:
// - Every rounding is half-up: a 5 rounds away from zero (2.345 -> 2.35, -2.345 -> -2.35).
// - Money is rounded to 2 places once, at the end of each line or total, never on the way (lineAmount).
// - Unit prices (rates) keep 6 places, so 0.375 is exact (RC-008).
// - Quantities keep their unit's places, 0 to 3 (the unit decides; roundQty, fitsUnit).
import { Decimal as DecimalJs } from 'decimal.js';
import { ToWords } from 'to-words/en-IN';
import { z } from 'zod';

/** A decimal.js class of our own, so no other code's global Decimal settings can change ours. */
export const Decimal = DecimalJs.clone({ precision: 40, rounding: DecimalJs.ROUND_HALF_UP, toExpNeg: -40, toExpPos: 40 });
export type Decimal = DecimalJs;

export const MONEY_PLACES = 2;
export const RATE_PLACES = 6;
export const MAX_QTY_PLACES = 3;

// Integer digits follow ADR-005's column widths: numeric(18,2) money, numeric(18,6) unit price, numeric(18,3)
// quantity, numeric(9,6) percent. No leading zeros, so "0001250.50" is refused.
const shape = (intDigits: number, places: number) => new RegExp(`^-?(0|[1-9]\\d{0,${intDigits - 1}})(\\.\\d{1,${places}})?$`);
const ANY_DECIMAL = /^-?\d+(\.\d+)?$/;
const MONEY_SHAPE = shape(16, MONEY_PLACES);
const RATE_SHAPE = shape(12, RATE_PLACES);
const QTY_SHAPE = shape(15, MAX_QTY_PLACES);
const PERCENT_SHAPE = shape(3, RATE_PLACES);

// The kinds of decimal string, as types (RAD-67): what a wire schema parsed or a rounding function made. A brand is a
// type only, so the value is still the string; E6's typed check refuses +, comparison and Number() on one, whatever
// it's named, and on a Decimal. Each is a string, so it passes anywhere a decimal string is taken.
/** Rupees to 2 places: moneyString's output, roundMoney and lineAmount. */
export type Money = string & z.$brand<'Money'>;
/** A unit price to 6 places: unitPriceString's output and roundRate. */
export type Rate = string & z.$brand<'Rate'>;
/** A quantity in its unit's places: quantityString's output and roundQty. */
export type Quantity = string & z.$brand<'Quantity'>;
/** A percentage: percentString's output. */
export type Percent = string & z.$brand<'Percent'>;

/** A decimal string or a Decimal. Strings must be plain decimals: no exponent, hex, spaces, `Infinity` or `NaN`. */
export type DecimalInput = string | Decimal;

/** Parses a plain decimal string strictly; decimal.js alone would accept "1e5", "0x10" and "Infinity". */
export function dec(x: DecimalInput): Decimal {
  if (typeof x !== 'string') return finite(new Decimal(x));
  if (!ANY_DECIMAL.test(x)) throw new RangeError(`Not a decimal number: "${x}"`);
  return new Decimal(x);
}

/** The sum of a list; 0 for an empty list. */
export const sum = (xs: readonly DecimalInput[]): Decimal => xs.reduce<Decimal>((s, x) => s.plus(dec(x)), new Decimal(0));

/** A division by zero gives Infinity or NaN in decimal.js; neither may reach a total or the database. */
function finite(d: Decimal): Decimal {
  if (!d.isFinite()) throw new RangeError(`Not a finite number: ${d.toString()}`);
  return d;
}

const fixed = (d: Decimal, places: number) => {
  const r = finite(d).toDecimalPlaces(places, Decimal.ROUND_HALF_UP);
  return (r.isZero() ? r.abs() : r).toFixed(places); // never "-0.00"
};

const checkPlaces = (places: number) => {
  if (!Number.isInteger(places) || places < 0 || places > MAX_QTY_PLACES) {
    throw new RangeError(`A unit has 0 to ${MAX_QTY_PLACES} decimal places, not ${places}`);
  }
};

/** Money to 2 places, half-up: the wire form, for example "1250.50". */
export const roundMoney = (x: DecimalInput): Money => fixed(dec(x), MONEY_PLACES) as Money;
/** A unit price to 6 places, half-up: "0.375000". */
export const roundRate = (x: DecimalInput): Rate => fixed(dec(x), RATE_PLACES) as Rate;
/** A quantity to its unit's places (0 to 3), half-up. */
export function roundQty(x: DecimalInput, places: number): Quantity {
  checkPlaces(places);
  return fixed(dec(x), places) as Quantity;
}
/** Whether a quantity already fits its unit, so 1.5 of a Nos (0 places) item is refused, not rounded. */
export function fitsUnit(x: DecimalInput, places: number): boolean {
  checkPlaces(places);
  return dec(x).decimalPlaces() <= places;
}

/** A line's amount: quantity times rate, rounded to money once. 100000 at 0.375 is "37500.00" (RC-008). */
export const lineAmount = (qty: DecimalInput, rate: DecimalInput): Money => roundMoney(dec(qty).times(dec(rate)));

// Wire schemas. No .transform(): a contract describes the JSON exactly (ADR-001 §7a). Each takes a sign option, as
// the columns do: money({ signed: true }) for balances and round-off, otherwise not negative.
// The output carries its brand (Money, Rate, ...); the input is a plain string, as JSON sends it.
const decimalString = <B extends string>(re: RegExp, what: string) => (opts: { signed?: boolean } = {}) =>
  z.string().regex(re, `Enter ${what}`)
    .refine((s) => opts.signed === true || !s.startsWith('-'), `${what[0]?.toUpperCase()}${what.slice(1)} can't be negative`)
    .brand<B>();
/** Rupees with up to 2 decimals: "1250.50". */
export const moneyString = decimalString<'Money'>(MONEY_SHAPE, 'an amount with up to 2 decimals');
/** A unit price with up to 6 decimals: "0.375" (RC-008). ADR-005's unitPrice(). */
export const unitPriceString = decimalString<'Rate'>(RATE_SHAPE, 'a price with up to 6 decimals');
/** A percentage (GST, cess, TDS, discount) with up to 6 decimals, 0 to 100 unless the law allows more (a cess):
 * ADR-005's percent(). */
export const percentString = (opts: { max?: string } = {}) =>
  decimalString<'Percent'>(PERCENT_SHAPE, 'a percentage with up to 6 decimals')()
    // zod runs this even when the shape failed; a malformed string is the shape's error, never a throw (RAD-96).
    .refine((s) => !ANY_DECIMAL.test(s) || dec(s).lte(opts.max ?? '100'), `Enter a percentage up to ${opts.max ?? '100'}`);
/** A quantity with up to 3 decimals. The line's unit narrows it further (fitsUnit). */
export const quantityString = decimalString<'Quantity'>(QTY_SHAPE, 'a quantity with up to 3 decimals');

// Display, en-IN: lakh and crore grouping. Intl formats a numeric string exactly, with no float on the way.
// signDisplay 'negative' shows a value that rounds to zero as 0.00, never -0.00.
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2,
  maximumFractionDigits: 2, roundingMode: 'halfExpand', signDisplay: 'negative' });
const plain = Array.from({ length: RATE_PLACES + 1 }, (_, p) => new Intl.NumberFormat('en-IN',
  { minimumFractionDigits: p, maximumFractionDigits: p, roundingMode: 'halfExpand', signDisplay: 'negative' }));
const numeric = (x: DecimalInput): `${number}` => {
  const s = typeof x === 'string' ? x : x.toFixed();
  if (!ANY_DECIMAL.test(s)) throw new RangeError(`Not a decimal number: "${s}"`);
  return s as `${number}`; // checked just above; Intl takes a numeric string as an exact decimal
};

// Stored decimals as a person reads them (RAD-99): the columns' places dropped where they hold nothing, as the screens
// and the exports both show them (e2e on #199, #230 and #543). Exact: decimal.js, never a float.
/** A percentage, a quantity or another plain figure as written: "5.000000" reads 5, "2.500000" reads 2.5. */
export const asWritten = (x: DecimalInput): string => dec(x).toFixed();
/** A price: rupees and paise always ("85.50", "2450.00"), and more places only when they hold something ("12.345"). */
export function asPrice(x: DecimalInput): string {
  const d = dec(x);
  return d.toFixed(Math.max(2, d.decimalPlaces()));
}

/** "₹1,25,000.50". */
export const formatMoney = (x: DecimalInput): string => money.format(numeric(x));
/** Lakh and crore grouping with a fixed number of places (0 to 6): a quantity, a rate or an amount without "₹". */
export function formatNumber(x: DecimalInput, places: number): string {
  const f = plain[places];
  if (!Number.isInteger(places) || f === undefined) throw new RangeError(`0 to ${RATE_PLACES} places, not ${places}`);
  return f.format(numeric(x));
}

const words = new ToWords();
/** The invoice total in words: "One Lakh Twenty Five Thousand Rupees And Fifty Paise Only". */
export const amountInWords = (x: DecimalInput): string => words.convert(roundMoney(x), { currency: true });
