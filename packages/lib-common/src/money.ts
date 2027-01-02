// Money and numbers (M1-01, RC-215): decimal strings on the wire (ADR-001 §7a), decimal.js arithmetic, never a number.
// Rounding is half-up, away from zero; money to 2 places once per line or total (lineAmount), never on the way; rates
// keep 6 places (RC-008); quantities their unit's 0 to 3.
import { Decimal as DecimalJs } from 'decimal.js';
import { ToWords } from 'to-words/en-IN';
import { z } from 'zod';

// Our own decimal.js class, so no other code's global settings can change ours.
export const Decimal = DecimalJs.clone({ precision: 40, rounding: DecimalJs.ROUND_HALF_UP, toExpNeg: -40, toExpPos: 40 });
export type Decimal = DecimalJs;

export const MONEY_PLACES = 2;
export const RATE_PLACES = 6;
export const MAX_QTY_PLACES = 3;

// Integer digits follow ADR-005's column widths; no leading zeros.
const shape = (intDigits: number, places: number) => new RegExp(`^-?(0|[1-9]\\d{0,${intDigits - 1}})(\\.\\d{1,${places}})?$`);
const ANY_DECIMAL = /^-?\d+(\.\d+)?$/;
const MONEY_SHAPE = shape(16, MONEY_PLACES);
const RATE_SHAPE = shape(12, RATE_PLACES);
const QTY_SHAPE = shape(15, MAX_QTY_PLACES);
const PERCENT_SHAPE = shape(3, RATE_PLACES);

// Branded decimal strings (RAD-67): types only, so E6's typed check can refuse +, comparison and Number() on them.
export type Money = string & z.$brand<'Money'>;
export type Rate = string & z.$brand<'Rate'>;
export type Quantity = string & z.$brand<'Quantity'>;
export type Percent = string & z.$brand<'Percent'>;

export type DecimalInput = string | Decimal;

/** Parses a plain decimal string strictly; decimal.js alone would accept "1e5", "0x10" and "Infinity". */
export function dec(x: DecimalInput): Decimal {
  if (typeof x !== 'string') return finite(new Decimal(x));
  if (!ANY_DECIMAL.test(x)) throw new RangeError(`Not a decimal number: "${x}"`);
  return new Decimal(x);
}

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

export const roundMoney = (x: DecimalInput): Money => fixed(dec(x), MONEY_PLACES) as Money;
export const roundRate = (x: DecimalInput): Rate => fixed(dec(x), RATE_PLACES) as Rate;
export function roundQty(x: DecimalInput, places: number): Quantity {
  checkPlaces(places);
  return fixed(dec(x), places) as Quantity;
}
/** Whether a quantity already fits its unit, so 1.5 of a Nos (0 places) item is refused, not rounded. */
export function fitsUnit(x: DecimalInput, places: number): boolean {
  checkPlaces(places);
  return dec(x).decimalPlaces() <= places;
}

/** Quantity times rate, rounded to money once: 100000 at 0.375 is "37500.00" (RC-008). */
export const lineAmount = (qty: DecimalInput, rate: DecimalInput): Money => roundMoney(dec(qty).times(dec(rate)));

// Wire schemas, with no .transform() (ADR-001 §7a): not negative unless { signed: true }; the output carries its brand.
const decimalString = <B extends string>(re: RegExp, what: string) => (opts: { signed?: boolean } = {}) =>
  z.string().regex(re, `Enter ${what}`)
    .refine((s) => opts.signed === true || !s.startsWith('-'), `${what[0]?.toUpperCase()}${what.slice(1)} can't be negative`)
    .brand<B>();
export const moneyString = decimalString<'Money'>(MONEY_SHAPE, 'an amount with up to 2 decimals');
export const unitPriceString = decimalString<'Rate'>(RATE_SHAPE, 'a price with up to 6 decimals');
/** 0 to 100 unless the law allows more (a cess). */
export const percentString = (opts: { max?: string } = {}) =>
  decimalString<'Percent'>(PERCENT_SHAPE, 'a percentage with up to 6 decimals')()
    // zod runs this even when the shape failed; a malformed string is the shape's error, never a throw (RAD-96).
    .refine((s) => !ANY_DECIMAL.test(s) || dec(s).lte(opts.max ?? '100'), `Enter a percentage up to ${opts.max ?? '100'}`);
export const quantityString = decimalString<'Quantity'>(QTY_SHAPE, 'a quantity with up to 3 decimals');

// Display, en-IN: Intl formats a numeric string exactly; signDisplay 'negative' never shows -0.00.
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2,
  maximumFractionDigits: 2, roundingMode: 'halfExpand', signDisplay: 'negative' });
const plain = Array.from({ length: RATE_PLACES + 1 }, (_, p) => new Intl.NumberFormat('en-IN',
  { minimumFractionDigits: p, maximumFractionDigits: p, roundingMode: 'halfExpand', signDisplay: 'negative' }));
const numeric = (x: DecimalInput): `${number}` => {
  const s = typeof x === 'string' ? x : x.toFixed();
  if (!ANY_DECIMAL.test(s)) throw new RangeError(`Not a decimal number: "${s}"`);
  return s as `${number}`; // checked just above; Intl takes a numeric string as an exact decimal
};

const quantity = new Intl.NumberFormat('en-IN', { maximumFractionDigits: RATE_PLACES, signDisplay: 'negative' });

// Stored decimals as a person reads them, empty places dropped (RAD-99, e2e on #199, #230 and #543).
/** "5.000000" reads 5, "2.500000" reads 2.5. */
export const asWritten = (x: DecimalInput): string => dec(x).toFixed();
/** A quantity as a person reads it (D-028): "1,00,000", decimals only when there are any. Not for input boxes or exports. */
export const asQuantity = (x: DecimalInput): string => quantity.format(numeric(x));
/** Rupees and paise always ("85.50"), more places only when they hold something ("12.345"). */
export function asPrice(x: DecimalInput): string {
  const d = dec(x);
  return d.toFixed(Math.max(2, d.decimalPlaces()));
}

/** "₹1,25,000.50". */
export const formatMoney = (x: DecimalInput): string => money.format(numeric(x));
const unit = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2,
  maximumFractionDigits: RATE_PLACES, signDisplay: 'negative' });
/** A rate as money: paise always, more places only when they hold something ("₹45,00,000.00", "₹12.345"). */
export const formatRate = (x: DecimalInput): string => unit.format(numeric(x));
/** Lakh and crore grouping with 0 to 6 places, without "₹". */
export function formatNumber(x: DecimalInput, places: number): string {
  const f = plain[places];
  if (!Number.isInteger(places) || f === undefined) throw new RangeError(`0 to ${RATE_PLACES} places, not ${places}`);
  return f.format(numeric(x));
}

const words = new ToWords();
/** The invoice total in words: "One Lakh Twenty Five Thousand Rupees And Fifty Paise Only". */
export const amountInWords = (x: DecimalInput): string => words.convert(roundMoney(x), { currency: true });
