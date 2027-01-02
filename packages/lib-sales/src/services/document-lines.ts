// What quotes and orders share (M3-08, RAD-112): their party (one we sell to), their lines (items that exist, in
// quantities their units allow), their dates (ADR-007 §4).
import { asQuantity, dec } from '@radcore/lib-common';
import { getPartyById, samePerson, SELLS_TO_KINDS, systemPartyId } from '@radcore/lib-accounts';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { batchNumbers, checkQuantity, itemLabels, serialKey } from '@radcore/lib-stock';
import { pickedBatchKey, type Picks, type Returned } from './delivered.ts';

export type LineIn = { itemId: string; qty: string; rate: string; discountPercent: string };

/** The Counter customer buys only through the quick bill, which bills at the counter what it delivers there (the
 * architect on RAD-115): an order of its own, or a quote that becomes one, would wait under a party no one owns. */
export async function refuseCounterCustomer(ctx: Ctx, partyId: string): Promise<void> {
  if (partyId === await systemPartyId(ctx, 'walk_in')) {
    throw new AppError('counter_customer_only', 'The Counter customer buys only through the quick bill',
      [{ path: ['partyId'], code: 'counter_customer_only', message: 'Choose a named party, or use the quick bill' }]);
  }
}

/** The party, if it's one we sell to and switched on: a customer, dealer or franchisee. Answers its name. `open`: for
 * work it already has, which finishes on a record merged into another, off as that is (D-073). */
export async function sellingTo(ctx: Ctx, partyId: string, open = false): Promise<string> {
  const party = await getPartyById(ctx, { id: partyId }).catch((e: unknown) => {
    if (e instanceof AppError && e.code === 'not_found') {
      throw new AppError('unknown_party', 'There is no such party', [{ path: ['partyId'], code: 'unknown', message: 'Choose a party' }]);
    }
    throw e;
  });
  const off = !party.active && !(open && (await samePerson(ctx, partyId)).person !== partyId.toLowerCase());
  if (off || !party.kinds.some((k) => (SELLS_TO_KINDS as readonly string[]).includes(k))) {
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
        [{ path: ['lines', n, 'batches', b, 'qty'], code: 'over_quantity', message: `${asQuantity(left)} of this batch still out` }]);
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
export async function labelled<L extends { itemId: string; itemName?: string | null }>(ctx: Ctx, lines: readonly L[]):
  Promise<(Omit<L, 'itemName'> & { sku: string; name: string })[]> {
  const labels = await itemLabels(ctx, lines.map((l) => l.itemId));
  // A posted line keeps the name it posted under (D-066); a draft, and a document that never posts, has today's.
  return lines.map(({ itemName, ...l }) => ({ ...l, sku: labels.get(l.itemId)?.sku ?? '', name: itemName ?? labels.get(l.itemId)?.name ?? '' }));
}

/** Each line's picked batches with their numbers (ui-2's return form, #293), read from lib-stock: "batch unknown" (a
 * negative-stock delivery's part beyond what was on hand) has none. */
export async function numberedBatches<L extends { batches: readonly { batchId: string | null; qty: string }[] }>(ctx: Ctx, lines: readonly L[]):
  Promise<(L & { batches: { batchId: string | null; batchNo: string | null; qty: string }[] })[]> {
  const numbers = await batchNumbers(ctx, [...new Set(lines.flatMap((l) => l.batches.flatMap((b) => (b.batchId === null ? [] : [b.batchId]))))]);
  return lines.map((l) => ({ ...l, batches: l.batches.map((b) => ({ ...b, batchNo: b.batchId === null ? null : numbers.get(b.batchId) ?? null })) }));
}

/** Each returned unit's state is said, once for each of the line's serials and for no other (D-059). */
export function checkConditions(serials: readonly string[], conditions: Picks['conditions'], n: number): void {
  const keys = (of: readonly string[]) => of.map(serialKey).toSorted().join('\n');
  if (keys(serials) !== keys((conditions ?? []).map((c) => c.serialNo))) {
    const message = 'Say what condition each returned unit is in';
    throw new AppError('condition_required', message, [{ path: ['lines', n, 'conditions'], code: 'condition_required', message }]);
  }
}

/** The units coming back, each in the state said of it. */
export const unitsBack = (serials: readonly string[], conditions: Picks['conditions']) => serials.map((serialNo) => {
  const said = conditions?.find((c) => serialKey(c.serialNo) === serialKey(serialNo));
  return { serialNo, ...(said === undefined ? {} : { condition: said.condition }) };
});
