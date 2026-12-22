// What each PO line still offers to bill (RAD-226): its posted receipt lines the reader may see, with the accepted goods not yet
// billed. A bill's form starts from it, so the person isn't offered goods already billed or on another receipt. It reads quantities
// and the receipt's number only, from the receipts the reader can list (`listScope`, as `receiptLinesFor` scopes them), and its
// sum is the one posting checks (`acceptedLeft`, `billedQty`: billed.ts's rules hold).
import { goodsReceiptLines, goodsReceipts, purchasingTx } from '@radcore/db/purchasing';
import { dec } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { listScope } from '@radcore/lib-platform';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { billedQty } from './billed.ts';
import { acceptedLeft, returnedOf } from './received.ts';
import { minOf } from './shared.ts';

type Entry = { receiptId: string; receiptLineId: string; receiptNumber: string | null; qty: string };

/** Per PO line: one entry for each posted receipt line with accepted goods left to bill, oldest receipt first. A draft bill takes
 * nothing off it, as posting doesn't count drafts either. */
export async function toBillOf(ctx: Ctx, orderLineIds: readonly string[]): Promise<Map<string, Entry[]>> {
  const out = new Map<string, Entry[]>(orderLineIds.map((id) => [id, []]));
  if (orderLineIds.length === 0) return out;
  const rows = await purchasingTx(ctx).select({ id: goodsReceiptLines.id, receiptId: goodsReceipts.id, number: goodsReceipts.number,
    orderLineId: goodsReceiptLines.orderLineId, accepted: goodsReceiptLines.accepted, rejected: goodsReceiptLines.rejected })
    .from(goodsReceiptLines).innerJoin(goodsReceipts, eq(goodsReceipts.id, goodsReceiptLines.receiptId))
    .where(and(inArray(goodsReceiptLines.orderLineId, [...orderLineIds]), eq(goodsReceipts.status, 'posted'),
      listScope(ctx, 'purchasing:read', goodsReceipts.createdBy)))
    .orderBy(asc(goodsReceipts.businessDate), asc(goodsReceipts.number), asc(goodsReceipts.id), asc(goodsReceiptLines.lineNo));
  const ids = rows.map((r) => r.id);
  const used = await billedQty(ctx, ids);
  const back = await returnedOf(ctx, ids, { drafts: false });
  for (const r of rows) {
    const left = acceptedLeft(dec(r.accepted ?? '0'), dec(r.rejected ?? '0'), back.get(r.id) ?? dec('0'));
    // The accepted goods are billed first (F3), so what's billed comes off them before the rejects.
    const qty = left.minus(minOf(used.get(r.id) ?? dec('0'), left));
    if (qty.gt(0)) out.get(r.orderLineId)?.push({ receiptId: r.receiptId, receiptLineId: r.id, receiptNumber: r.number, qty: qty.toFixed(3) });
  }
  return out;
}
