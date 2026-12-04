// Small helpers lib-purchasing's services share (RAD-177).
import type { JournalLine } from '@radcore/lib-accounts';
import { dec, indiaDate, roundMoney, type Decimal } from '@radcore/lib-common';
import { AppError } from '@radcore/lib-platform';

export const today = (): string => indiaDate(new Date());
export const zero = () => dec('0');
export const minOf = (a: Decimal, b: Decimal) => (a.lt(b) ? a : b);
export const sumOf = (xs: readonly string[]) => xs.reduce((s, x) => s.plus(dec(x)), dec('0'));
/** A `.catch` that names `path` on an AppError, and rethrows anything else. */
export const at = (path: (string | number)[]) => (e: unknown): never => {
  throw e instanceof AppError ? new AppError(e.code, e.message, [{ path, code: e.code, message: e.message }]) : e;
};
/** A journal line on `account`: a debit when `v` is above 0, a credit when below, none at 0. */
export const signed = (account: JournalLine['account'], v: Decimal, more: Partial<JournalLine> = {}): JournalLine[] =>
  (v.isZero() ? [] : [{ account, ...more, ...(v.gt(0) ? { debit: roundMoney(v) } : { credit: roundMoney(v.abs()) }) }]);
