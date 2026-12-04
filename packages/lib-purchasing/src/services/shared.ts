// Small helpers lib-purchasing's services share (RAD-177).
import type { JournalLine } from '@radcore/lib-accounts';
import { dec, roundMoney, type Decimal } from '@radcore/lib-common';
import { AppError } from '@radcore/lib-platform';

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
/** A dated list's page key (DATED_PAGE_KEY) for its last row. */
export const pageKey = (r: { businessDate: string; createdAt: string; id: string }) => ({ date: r.businessDate, at: r.createdAt, id: r.id });
/** An item's SKU, name and unit for a line, blank where its item can't be found. */
export const labelOf = (l: { sku: string; name: string; unit: string } | undefined) => ({ sku: l?.sku ?? '', name: l?.name ?? '', unit: l?.unit ?? '' });
/** A draft's tax worked out now, or the note saying why it can't be yet: our state isn't set, or an item has no GST rate. */
export const taxOrNote = <T>(work: Promise<T>): Promise<T | { note: string }> => work.catch((e: unknown) => {
  if (!(e instanceof AppError) || (e.code !== 'company_profile_incomplete' && e.code !== 'no_gst_rate')) throw e;
  return { note: e.code === 'company_profile_incomplete' ? 'Set the company’s state to work out the GST' : e.message };
});
