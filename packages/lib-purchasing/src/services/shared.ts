// Small helpers lib-purchasing's services share (RAD-177).
import type { JournalLine } from '@radcore/lib-accounts';
import { dec, roundMoney, type Decimal, type Masked } from '@radcore/lib-common';
import { AppError, type Ctx } from '@radcore/lib-platform';

/** Setting, placing, approving or entering a price needs seeing it (RAD-232, ADR-001 §7a: nobody sets what they can't see).
 * Receiving, inspecting and posting a receipt go by quantity and never ask. */
export const needCost = (ctx: Ctx, doing: string): void => {
  if (!ctx.can('cost:read')) throw new AppError('cost_read_needed', `You need cost-reading rights to ${doing}`);
};
/** A document's sections and notes (RAD-228), each after an item line that exists (0: before the first) and a section of
 * up to 100 characters (a note's 500 is the contract's); numbered in the order sent among those at one place. */
export function checkedTexts(texts: readonly { afterLine: number; kind: 'section' | 'note'; text: string }[] | undefined, lineCount: number) {
  const next = new Map<number, number>();
  return (texts ?? []).map((t, n) => {
    const bad = t.afterLine > lineCount ? 'afterLine' : t.kind === 'section' && [...t.text].length > 100 ? 'text' : null;
    if (bad !== null) {
      const message = bad === 'text' ? 'A section is at most 100 characters' : 'Put it after a line that exists';
      throw new AppError('invalid_input', message, [{ path: ['texts', n, bad], code: 'invalid', message }]);
    }
    const seq = next.get(t.afterLine) ?? 0;
    next.set(t.afterLine, seq + 1);
    return { ...t, seq };
  });
}
/** The texts a save leaves in place when it sends none (`sent` undefined): the document's own, each after the item line it
 * followed or, when the lines were cut below it, the new last line. An empty list removes them (RAD-228). */
export async function resolvedTexts(sent: Parameters<typeof checkedTexts>[0], existing: () => Promise<NonNullable<Parameters<typeof checkedTexts>[0]>>, lineCount: number) {
  if (sent !== undefined) return checkedTexts(sent, lineCount);
  return checkedTexts((await existing()).map((t) => ({ ...t, afterLine: Math.min(t.afterLine, lineCount) })), lineCount);
}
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
