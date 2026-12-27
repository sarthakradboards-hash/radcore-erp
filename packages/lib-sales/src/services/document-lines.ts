// What quotes and orders share (M3-08, RAD-112): their party (one we sell to), their lines (items that exist, in
// quantities their units allow), their dates (ADR-007 §4).
import { dec } from '@radcore/lib-common';
import { getPartyById, SELLS_TO_KINDS, systemPartyId } from '@radcore/lib-accounts';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { batchNumbers, checkQuantity, itemLabels, serialKey } from '@radcore/lib-stock';
import { pickedBatchKey, type Picks, type Returned } from './delivered.ts';

export type TextIn = { afterLine: number; kind: 'section' | 'note'; text: string };

/** A document's sections and notes (RAD-228), each after an item line that exists (0: before the first) and a section
 * of up to 100 characters (a note's 500 is the contract's); numbered in the order sent among those at one place. */
export function checkedTexts(texts: readonly TextIn[] | undefined, lineCount: number): (TextIn & { seq: number })[] {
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

/** The texts a save leaves in place: those sent, or, when none were sent (`undefined`, a caller that knows nothing of texts,
 * as a Shopify edit), the ones the document has, each keeping its position, not its item: the line number it follows (`afterLine`, so a Shopify edit that reorders items
 * leaves it after the same number) or, when the lines
 * were cut below it, the new last line. An empty list removes them. */
export async function resolvedTexts(sent: readonly TextIn[] | undefined, existing: () => Promise<readonly TextIn[]>, lineCount: number) {
  if (sent !== undefined) return checkedTexts(sent, lineCount);
  return checkedTexts((await existing()).map((t) => ({ ...t, afterLine: Math.min(t.afterLine, lineCount) })), lineCount);
}

export type LineIn = { itemId: string; qty: string; rate: string; discountPercent: string };

/** The Counter customer buys only through the quick bill, which bills at the counter what it delivers there (the
 * architect on RAD-115): an order of its own, or a quote that becomes one, would wait under a party no one owns. */
export async function refuseCounterCustomer(ctx: Ctx, partyId: string): Promise<void> {
  if (partyId === await systemPartyId(ctx, 'walk_in')) {
    throw new AppError('counter_customer_only', 'The Counter customer buys only through the quick bill',
      [{ path: ['partyId'], code: 'counter_customer_only', message: 'Choose a named party, or use the quick bill' }]);
  }
}

/** The party, if it's one we sell to and switched on: a customer, dealer or franchisee. Answers its name. */
export async function sellingTo(ctx: Ctx, partyId: string): Promise<string> {
  const party = await getPartyById(ctx, { id: partyId }).catch((e: unknown) => {
    if (e instanceof AppError && e.code === 'not_found') {
      throw new AppError('unknown_party', 'There is no such party', [{ path: ['partyId'], code: 'unknown', message: 'Choose a party' }]);
    }
    throw e;
  });
  if (!party.active || !party.kinds.some((k) => (SELLS_TO_KINDS as readonly string[]).includes(k))) {
    throw new AppError('not_a_customer', `${party.name} isn’t a customer, dealer or franchisee we sell to`,
      [{ path: ['partyId'], code: 'not_a_customer', message: party.active ? 'Choose a party we sell to' : 'This party is switched off' }]);
  }
  return party.name;
}

/** Re-throws an AppError as itself at `path`, for a check of one field: `.catch(atPath(['lines', n, 'qty']))`. */
export const atPath = (path: (string | number)[]) => (e: unknown): never => {
  throw e instanceof AppError ? new AppError(e.code, e.message, [{ path, code: e.code, message: e.message }]) : e;
};

/** Goods back come from the batches and serials a line went out with (`picks`), each batch no more than went out in it
 * less what came back (`was`), each serial one still out; else refused as `notOut` words it (`stillOut`: how the batch
 * refusal ends). */
export function checkStillOut(l: { batches?: Picks['batches'] | undefined; serials?: string[] | undefined }, picks: Picks, was: Returned | undefined,
  n: number, stillOut: string, notOut: (path: (string | number)[], message: string) => AppError): void {
  for (const [b, batch] of (l.batches ?? []).entries()) {
    const left = picks.batches.filter((p) => p.batchId === batch.batchId).reduce((s, p) => s.plus(dec(p.qty)), dec('0'))
      .minus(dec(was?.batches.get(pickedBatchKey(batch.batchId)) ?? '0'));
    if (dec(batch.qty).gt(left)) {
      throw new AppError('over_quantity', `That’s more of a batch than went out in it and ${stillOut}`,
        [{ path: ['lines', n, 'batches', b, 'qty'], code: 'over_quantity', message: `${left.toFixed()} of this batch still out` }]);
    }
  }
  const took = new Set(picks.serials.map(serialKey));
  for (const [s, serial] of (l.serials ?? []).entries()) {
    if (!took.has(serialKey(serial)) || was?.serials.get(serialKey(serial)) === true) throw notOut(['lines', n, 'serials', s], `${serial} isn’t out on this line`);
  }
}

/** Each line's item exists and its quantity fits the item's unit (RC-162), numbered from 1 in the order sent. */
export async function checkedLines(ctx: Ctx, lines: readonly LineIn[]): Promise<(LineIn & { lineNo: number })[]> {
  for (const [n, line] of lines.entries()) {
    await checkQuantity(ctx, line.itemId, line.qty).catch((e: unknown) => {
      if (e instanceof AppError && e.code === 'not_found') {
        throw new AppError('unknown_item', 'One of these items doesn’t exist', [{ path: ['lines', n, 'itemId'], code: 'unknown', message: 'Choose an item' }]);
      }
      atPath(['lines', n, 'qty'])(e);
    });
  }
  return lines.map((l, i) => ({ ...l, lineNo: i + 1 }));
}

/** Each line with its item's SKU and name, in one read of lib-stock's items (RAD-125). An item gone since shows empty. */
export async function labelled<L extends { itemId: string }>(ctx: Ctx, lines: readonly L[]): Promise<(L & { sku: string; name: string })[]> {
  const labels = await itemLabels(ctx, lines.map((l) => l.itemId));
  return lines.map((l) => ({ ...l, sku: labels.get(l.itemId)?.sku ?? '', name: labels.get(l.itemId)?.name ?? '' }));
}

/** Each line's picked batches with their numbers (ui-2's return form, #293), read from lib-stock: "batch unknown" (a
 * negative-stock delivery's part beyond what was on hand) has none. */
export async function numberedBatches<L extends { batches: readonly { batchId: string | null; qty: string }[] }>(ctx: Ctx, lines: readonly L[]):
  Promise<(L & { batches: { batchId: string | null; batchNo: string | null; qty: string }[] })[]> {
  const numbers = await batchNumbers(ctx, [...new Set(lines.flatMap((l) => l.batches.flatMap((b) => (b.batchId === null ? [] : [b.batchId]))))]);
  return lines.map((l) => ({ ...l, batches: l.batches.map((b) => ({ ...b, batchNo: b.batchId === null ? null : numbers.get(b.batchId) ?? null })) }));
}
