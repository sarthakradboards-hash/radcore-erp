// Small helpers lib-purchasing's services share (RAD-177).
import type { JournalLine } from '@radcore/lib-accounts';
import { dec, roundMoney, type Decimal, type Masked } from '@radcore/lib-common';
import { AppError, type Ctx } from '@radcore/lib-platform';

/** Setting, placing, approving or entering a price needs seeing it (RAD-232, ADR-001 §7a: nobody sets what they can't see).
 * Receiving, inspecting and posting a receipt go by quantity and never ask. */
export const needCost = (ctx: Ctx, doing: string): void => {
  if (!ctx.can('cost:read')) throw new AppError('cost_read_needed', `You need cost-reading rights to ${doing}`);
};
/** A contract's answer without the `{ masked }` its cost() fields allow on the wire. */
export type Unmasked<T> = T extends Masked ? never : T extends object ? { [K in keyof T]: Unmasked<T[K]> } : T;
/** A service answers the figure, never the mask (the handler masks, on the way out): so a print or another service reads
 * it as plain, with the type to match. */
export const plainOf = <T>(answer: T): Unmasked<T> => answer as Unmasked<T>;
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
/** Spreads `total` over `weights` by value, to the paisa, the last taking what's left so the shares add up exactly. */
export function spread(total: Decimal, weights: readonly Decimal[]): Decimal[] {
  const sum = weights.reduce((s, w) => s.plus(w), zero());
  let left = total;
  return weights.map((w, i) => {
    if (i === weights.length - 1) return left;
    const share = sum.isZero() ? zero() : dec(roundMoney(total.times(w).div(sum)));
    left = left.minus(share);
    return share;
  });
}
