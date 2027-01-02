// Supplier returns (M4-05, RAD-140; ADR-008 §1, §3, §4, §8, §12; ADR-006 §5, §6, F4). A return takes rejects back to
// their supplier out of a rejects place, each line naming the receipt line its goods came in on. Posting sends the goods
// out at the rejects place's average, their units `returned_to_supplier`, and posts Dr Goods Received Not Billed at
// the receipt line's rate for its unbilled part, and its billed part as a debit note (debit-notes.ts): Dr Creditors, Cr
// Input GST at the bills' rates. Cr Stock in Hand at the value out, any difference to Cost of Goods Sold (F4 and its
// variants, the architect on RAD-140). It takes what went back off its PO lines' received quantities, so a PO its
// receipts closed opens again and the replacement comes in on the same PO (Sarthak, 23 Nov); a PO closed short stays
// closed. Cancelling reverses its debit note's applications, then mirrors it.
// Lock order (§12): period → its POs → its receipts → the return → its bills → stock → the JV, SR and DBN turns → numbers.
import { after, purchaseBills, purchaseOrderLines, purchasingTx, supplierReturnLines, supplierReturns } from '@radcore/db/purchasing';
import { listFilterOf, creditApplicationsOf, holdPeriod, JOURNAL_SERIES, postEntry, reverseEntriesOf, supplierNumbers, type JournalLine } from '@radcore/lib-accounts';
import { asQuantity, dec, formatDate, roundMoney, type In, type Money, type Out, type Quantity } from '@radcore/lib-common';
import {
  AppError, cursorOf, DATED_PAGE_KEY, defineSeries, holdSeries, insertOne, listScope, nextNumber, pageRows, principalId, rowOf, today, wrongStatus,
  type Ctx,
} from '@radcore/lib-platform';
import {
  batchOwners, checkPlace, checkQuantity, holdStock, itemFlags, itemLabels, placeNames, postStock, reverseStock, serialKey, type StockOut,
} from '@radcore/lib-stock';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type {
  cancelSupplierReturn, createSupplierReturn, deleteSupplierReturn, getSupplierReturn, listSupplierReturns, postSupplierReturn,
  updateSupplierReturn,
} from '../contract.ts';
import {
  applyToBills, DEBIT_NOTE_SERIES, debitTotals, lockDebitedBills, splitLines, storedDebits, unapply, writeDebits,
} from './debit-notes.ts';
import { lockOrdersFor, receiptSources, receivedOf, returnedOf, settleOrders } from './received.ts';
import { receiptLinesFor } from './receipt-lines.ts';
import { at, labelOf, needCost, pageKey, signed, sumOf } from './shared.ts';
import { buyingFrom, supplierNames } from './suppliers.ts';

type Row = typeof supplierReturns.$inferSelect;
type Draft = Omit<In<typeof createSupplierReturn>, 'supplierId'> & { supplierId: string };
type LineIn = Draft['lines'][number];
type Picks = { batches: LineIn['batches']; serials: LineIn['serials'] };
type ReceiptLine = Awaited<ReturnType<typeof receiptLinesFor>>[number];

/** The returns series (ADR-008 §3): SR/YY-YY/NNNNN, drawn as it posts. */
export const RETURN_SERIES = defineSeries('purchasing.return', 'SR', { digits: 5, label: 'Supplier returns' });

const SOURCE = 'supplier_returns';
const refuse = (code: string, message: string, path: (string | number)[]) => new AppError(code, message, [{ path, code, message }]);

/** The return within the principal's scope for `key`, by its maker (ADR-008 §13), else not_found; locked to change it. */
async function returnOf(ctx: Ctx, id: string, key: string, forUpdate = false): Promise<Row> {
  const row = await rowOf(purchasingTx(ctx).select().from(supplierReturns).where(eq(supplierReturns.id, id)).limit(1), forUpdate,
    'There is no such supplier return');
  ctx.see(key, { owner: row.createdBy });
  return row;
}

const linesOf = (ctx: Ctx, id: string) => purchasingTx(ctx).select().from(supplierReturnLines)
  .where(eq(supplierReturnLines.returnId, id)).orderBy(asc(supplierReturnLines.lineNo));
type Line = Awaited<ReturnType<typeof linesOf>>[number];
const receivedBy = (receipt: ReadonlyMap<string, ReceiptLine>) => new Map([...receipt.values()].map((x) => [x.id, x]));
const asDraftLines = (lines: readonly Line[]): LineIn[] => lines.map((l) => ({ receiptLineId: l.receiptLineId, qty: l.qty as Quantity,
  ...(l.picks as Picks) }));

/**
 * A draft's checks (§4, §8): not after today; the supplier one we buy from; the place a rejects place; each line a posted
 * receipt line of that supplier's, in the principal's scope; its quantity in the item's unit, split over that supplier's
 * own batches of the item, with a serial for each unit of a serialised item; and no receipt line sending back more than
 * came in on it, less what other returns sent, drafts too unless it's posting (`over_received`). Answers its receipt lines.
 */
async function checkDraft(ctx: Ctx, d: Draft, o: { except?: string; posting: boolean }): Promise<Map<string, ReceiptLine>> {
  if (d.businessDate > today()) throw refuse('date_in_future', 'A return can’t be dated after today', ['businessDate']);
  await buyingFrom(ctx, d.supplierId);
  await checkPlace(ctx, d.locationId, { rejects: true });
  const receipt = new Map((await receiptLinesFor(ctx, d.lines.map((l) => l.receiptLineId), { forUpdate: false })).map((r) => [r.id, r]));
  const flags = await itemFlags(ctx, [...receipt.values()].map((r) => r.itemId));
  const owners = await batchOwners(ctx, d.lines.flatMap((l) => l.batches.map((b) => b.batchId)));
  const asked = new Map<string, ReturnType<typeof dec>>();
  const seen = new Set<string>();
  for (const [n, l] of d.lines.entries()) {
    const r = receipt.get(l.receiptLineId);
    if (r === undefined) throw refuse('unknown_receipt_line', 'There is no such goods receipt line', ['lines', n, 'receiptLineId']);
    if (r.status !== 'posted') throw refuse('receipt_not_posted', `That goods receipt is ${r.status}`, ['lines', n, 'receiptLineId']);
    if (r.supplierId !== d.supplierId) throw refuse('other_supplier', 'Those goods came from another supplier', ['lines', n, 'receiptLineId']);
    if (!dec(l.qty).gt(0)) throw refuse('qty_not_positive', 'Enter how many go back', ['lines', n, 'qty']);
    for (const [path, q] of [[['lines', n, 'qty'], l.qty], ...l.batches.map((b, i) => [['lines', n, 'batches', i, 'qty'], b.qty] as const)] as const) {
      await checkQuantity(ctx, r.itemId, q).catch(at([...path]));
    }
    if (!sumOf(l.batches.map((b) => b.qty)).eq(dec(l.qty))) {
      throw refuse('batches_mismatch', 'The batches add up to how many go back', ['lines', n, 'batches']);
    }
    for (const [i, b] of l.batches.entries()) {
      const owner = owners.get(b.batchId);
      if (owner?.itemId !== r.itemId || owner.supplierId !== d.supplierId) {
        throw refuse('unknown_batch', 'That isn’t one of this supplier’s batches of the item', ['lines', n, 'batches', i, 'batchId']);
      }
    }
    if (flags.get(r.itemId)?.serialised !== true) {
      if (l.serials.length > 0) throw refuse('not_serialised', 'This item isn’t tracked by serial', ['lines', n, 'serials']);
    } else if (!dec(String(l.serials.length)).eq(dec(l.qty))) {
      throw refuse('serials_mismatch', 'Name a serial for each unit going back', ['lines', n, 'serials']);
    }
    for (const [s, serial] of l.serials.entries()) {
      const key = `${r.itemId} ${serialKey(serial)}`;
      if (seen.has(key)) throw refuse('serial_twice', `${serial} is named twice`, ['lines', n, 'serials', s]);
      seen.add(key);
    }
    asked.set(r.id, (asked.get(r.id) ?? dec('0')).plus(dec(l.qty)));
  }
  const back = await returnedOf(ctx, [...asked.keys()], { drafts: !o.posting, ...(o.except === undefined ? {} : { except: o.except }) });
  for (const [n, l] of d.lines.entries()) {
    const r = receipt.get(l.receiptLineId) as ReceiptLine;
    const left = dec(r.received).minus(back.get(r.id) ?? dec('0'));
    if ((asked.get(r.id) ?? dec('0')).gt(left)) {
      throw refuse('over_received', `Only ${asQuantity(left)} of that receipt line is left to send back`, ['lines', n, 'qty']);
    }
  }
  return receipt;
}

const writeLines = async (ctx: Ctx, returnId: string, d: Draft, receipt: Map<string, ReceiptLine>) => {
  await purchasingTx(ctx).insert(supplierReturnLines).values(d.lines.map((l, i) => ({ returnId, lineNo: i + 1, receiptLineId: l.receiptLineId,
    itemId: receipt.get(l.receiptLineId)?.itemId ?? '', qty: l.qty, picks: { batches: l.batches, serials: l.serials } })));
};
const header = (d: Draft) => ({ businessDate: d.businessDate, locationId: d.locationId, reason: d.reason, notes: d.notes });

/** A return of goods already billed ends in a debit note, the bill's price: refused at the draft for someone who can't see it, not at Post (RAD-232). */
async function needCostIfBilled(ctx: Ctx, id: string): Promise<void> {
  if (ctx.can('cost:read')) return;
  const lines = await linesOf(ctx, id);
  const receipt = new Map((await receiptLinesFor(ctx, lines.map((l) => l.receiptLineId), { forUpdate: false })).map((x) => [x.id, x]));
  const { splits } = await draftSplit(ctx, lines, receipt);
  if (splits !== null && debitTotals(splits) !== null) needCost(ctx, 'return goods that are already billed');
}

/** POST /purchasing/returns (supplier_returns:write): a new draft. */
export async function addReturn(ctx: Ctx, input: In<typeof createSupplierReturn>): Promise<Out<typeof createSupplierReturn>> {
  const receipt = await checkDraft(ctx, input, { posting: false });
  const row = await insertOne(purchasingTx(ctx).insert(supplierReturns).values({ partyId: input.supplierId, ...header(input) })
    .returning({ id: supplierReturns.id }));
  await writeLines(ctx, row.id, input, receipt);
  await needCostIfBilled(ctx, row.id);
  return { id: row.id };
}

/** PUT /purchasing/returns/:id (supplier_returns:write): a draft rewritten whole. */
export async function changeReturn(ctx: Ctx, { id, ...input }: In<typeof updateSupplierReturn>): Promise<Out<typeof updateSupplierReturn>> {
  const r = await returnOf(ctx, id, 'supplier_returns:write', true);
  if (r.status !== 'draft') throw wrongStatus('return', r.status, 'changed');
  const d = { ...input, supplierId: r.partyId };
  const receipt = await checkDraft(ctx, d, { except: id, posting: false });
  const tx = purchasingTx(ctx);
  await tx.update(supplierReturns).set(header(d)).where(eq(supplierReturns.id, id));
  await tx.delete(supplierReturnLines).where(eq(supplierReturnLines.returnId, id));
  await writeLines(ctx, id, d, receipt);
  await needCostIfBilled(ctx, id);
  return {};
}

/** DELETE /purchasing/returns/:id (supplier_returns:write): a draft thrown away. */
export async function dropReturn(ctx: Ctx, { id }: In<typeof deleteSupplierReturn>): Promise<Out<typeof deleteSupplierReturn>> {
  const r = await returnOf(ctx, id, 'supplier_returns:write', true);
  if (r.status !== 'draft') throw wrongStatus('return', r.status, 'deleted: cancel it instead');
  await purchasingTx(ctx).delete(supplierReturns).where(eq(supplierReturns.id, id));
  return {};
}

/** The POs these receipt lines came in on, locked first (§12), to settle once the return posts or is cancelled. */
const lockOrders = async (ctx: Ctx, lines: readonly Line[]) => {
  const sources = await receiptSources(ctx, lines.map((l) => l.receiptLineId));
  return { sources, orders: await lockOrdersFor(ctx, [...sources.values()].map((x) => x.orderId)) };
};

/** POST /purchasing/returns/:id/post (supplier_returns:write): the goods back to their supplier (§8, F4). */
export async function postReturn(ctx: Ctx, { id }: In<typeof postSupplierReturn>): Promise<Out<typeof postSupplierReturn>> {
  // §12: the period first, so read the draft unlocked to learn its date and sources, then lock its POs, its receipts, itself.
  const seen = await returnOf(ctx, id, 'supplier_returns:write');
  if (seen.status !== 'draft') throw wrongStatus('return', seen.status, 'posted');
  await holdPeriod(ctx, seen.businessDate);
  const first = await linesOf(ctx, id);
  const { orders } = await lockOrders(ctx, first);
  await receiptLinesFor(ctx, first.map((l) => l.receiptLineId), { forUpdate: true });
  const r = await returnOf(ctx, id, 'supplier_returns:write', true);
  if (r.status !== 'draft') throw wrongStatus('return', r.status, 'posted');
  const lines = await linesOf(ctx, id);
  const draft = { ...r, supplierId: r.partyId, lines: asDraftLines(lines) };
  const receipt = await checkDraft(ctx, draft, { except: id, posting: true });
  for (const [n, l] of lines.entries()) {
    const came = receipt.get(l.receiptLineId)?.receiptDate ?? r.businessDate;
    if (r.businessDate < came) throw refuse('date_before_source', `Those goods came in on ${formatDate(came)}`, ['lines', n, 'receiptLineId']);
  }
  // Each line split, unbilled first, then against its bills latest first, which are locked here, after the return (§12).
  const splits = await splitLines(ctx, lines, receivedBy(receipt), { forUpdate: true });
  for (const [n, s] of splits.entries()) {
    for (const d of s.debits) {
      if (r.businessDate < d.billDate) throw refuse('date_before_source', `Bill ${d.billNumber} is dated ${formatDate(d.billDate)}`, ['lines', n, 'receiptLineId']);
    }
  }
  const dn = debitTotals(splits);
  // A debit note is the bill's price, so raising one needs seeing it; a return of unbilled goods goes by quantity.
  if (dn !== null) needCost(ctx, 'raise a debit note');
  const picks = (l: Line) => l.picks as Picks;
  await holdStock(ctx, lines.map((l) => ({ itemId: l.itemId, locationId: r.locationId, serials: picks(l).serials })));
  await holdSeries(ctx, dn === null ? [JOURNAL_SERIES, RETURN_SERIES] : [JOURNAL_SERIES, RETURN_SERIES, DEBIT_NOTE_SERIES]);
  const number = await nextNumber(ctx, RETURN_SERIES, r.businessDate);
  const debitNoteNumber = dn === null ? null : await nextNumber(ctx, DEBIT_NOTE_SERIES, r.businessDate);
  const outs: StockOut[] = lines.map((l) => ({ itemId: l.itemId, locationId: r.locationId, sourceLineId: l.id, qty: l.qty as Quantity,
    batches: picks(l).batches.map((b) => ({ batchId: b.batchId, qty: b.qty as Quantity })),
    units: picks(l).serials.map((serialNo) => ({ serialNo })), unitEvent: 'returned_to_supplier' }));
  const moved = (await postStock(ctx, { sourceTable: SOURCE, sourceId: id, businessDate: r.businessDate, outs }))
    .filter((m) => m.direction === 'out');
  // The architect on RAD-140: the goods leave at the rejects place's average, a serialised unit at its own cost (D-105),
  // the stock side, while the supplier's side stays at the documents' values: Goods Received Not Billed gets back what it
  // accrued, the receipt line's rate × the unbilled quantity (F4), and the debit note is at its bills' rates. Any difference
  // goes to Cost of Goods Sold, as a bill's price difference on goods no longer on hand does (ADR-006 §4).
  const rateOf = (l: Line) => receipt.get(l.receiptLineId)?.rate ?? '0';
  const accrued = lines.map((_, i) => splits[i]?.unbilledValue ?? ('0.00' as Money));
  const value = roundMoney(sumOf(accrued));
  const docs: JournalLine[] = [
    ...signed({ system: 'grni' }, dec(value)),
    ...(dn === null ? [] : [...signed({ system: 'creditors' }, dec(dn.total), { partyId: r.partyId }),
      ...signed({ system: 'input_cgst' }, dec(dn.claimed.cgst).neg()), ...signed({ system: 'input_sgst' }, dec(dn.claimed.sgst).neg()),
      ...signed({ system: 'input_igst' }, dec(dn.claimed.igst).neg()), ...signed({ system: 'round_off' }, dec(dn.roundOff).neg())]),
    ...moved.flatMap((m) => signed({ system: 'stock' }, dec(m.value).neg(), { itemId: m.itemId, locationId: m.locationId })),
  ];
  const balance = docs.reduce((s, l) => s.plus(dec(l.debit ?? '0')).minus(dec(l.credit ?? '0')), dec('0'));
  const entryLines: JournalLine[] = [...docs, ...signed({ system: 'cogs' }, balance.neg())];
  // Free goods (rate 0, at nothing on the shelf) carry no value, and post no entry: an entry has two lines or more.
  const entry = entryLines.length < 2 ? null : await postEntry(ctx, { kind: 'supplier_return', businessDate: r.businessDate,
    source: { table: SOURCE, id }, lines: entryLines });
  const tx = purchasingTx(ctx);
  for (const [i, l] of lines.entries()) {
    const m = moved[i];
    await tx.update(supplierReturnLines).set({ rate: rateOf(l), unbilledQty: (splits[i]?.unbilledQty ?? dec('0')).toFixed(3),
      unbilledValue: accrued[i] ?? '0.00', movementId: m?.id ?? null }).where(eq(supplierReturnLines.id, l.id));
  }
  await writeDebits(ctx, id, splits);
  const none = '0.00' as Money;
  await tx.update(supplierReturns).set({ status: 'posted', number, unbilledValue: value, postedEntryId: entry?.id ?? null, debitNoteNumber,
    placeOfSupply: dn?.placeOfSupply ?? null, taxable: dn?.taxable ?? none, cgst: dn?.cgst ?? none, sgst: dn?.sgst ?? none, igst: dn?.igst ?? none,
    roundOff: dn?.roundOff ?? none, total: dn?.total ?? none }).where(eq(supplierReturns.id, id));
  if (dn !== null) await applyToBills(ctx, id, splits, dn.total, r.businessDate);
  await settleOrders(ctx, orders);
  return { number, debitNoteNumber };
}

/** POST /purchasing/returns/:id/cancel (supplier_returns:write): its mirror, dated the cancellation's day; its units back
 * at the rejects place as `received`, and its PO lines' received quantities back up, unless the replacement has come in
 * on the PO since (`replacement_received`). */
export async function cancelReturnNow(ctx: Ctx, { id, businessDate, reason }: In<typeof cancelSupplierReturn>): Promise<Out<typeof cancelSupplierReturn>> {
  await holdPeriod(ctx, businessDate);
  await returnOf(ctx, id, 'supplier_returns:write');
  const first = await linesOf(ctx, id);
  // Every receipt line the return names, whoever made the receipt: the return is the canceller's, so its POs are locked,
  // checked and settled whatever the canceller may read (auditor-2 on #379).
  const { sources, orders } = await lockOrders(ctx, first);
  const r = await returnOf(ctx, id, 'supplier_returns:write', true);
  if (r.status !== 'posted') throw wrongStatus('return', r.status, 'cancelled');
  await lockDebitedBills(ctx, id);
  if (businessDate > today()) throw refuse('date_in_future', 'A cancellation can’t be dated after today', ['businessDate']);
  if (businessDate < r.businessDate) throw refuse('date_before_source', `The return is dated ${formatDate(r.businessDate)}`, ['businessDate']);
  const back = new Map<string, ReturnType<typeof dec>>();
  for (const l of first) {
    const orderLineId = sources.get(l.receiptLineId)?.orderLineId;
    if (orderLineId !== undefined) back.set(orderLineId, (back.get(orderLineId) ?? dec('0')).plus(dec(l.qty)));
  }
  const got = await receivedOf(ctx, [...back.keys()], { drafts: false });
  const ordered = back.size === 0 ? [] : await purchasingTx(ctx).select({ id: purchaseOrderLines.id, qty: purchaseOrderLines.qty })
    .from(purchaseOrderLines).where(inArray(purchaseOrderLines.id, [...back.keys()]));
  for (const o of ordered) {
    if ((got.get(o.id) ?? dec('0')).plus(back.get(o.id) ?? dec('0')).gt(dec(o.qty))) {
      throw new AppError('replacement_received', 'The replacement for these goods has come in on the purchase order since, so this return can’t be undone');
    }
  }
  // Its debit note's applications first (§8), so its bills are open again before the return is undone.
  await unapply(ctx, id, businessDate, reason);
  await reverseStock(ctx, { sourceTable: SOURCE, sourceId: id, businessDate });
  const [own] = r.postedEntryId === null ? [] : await reverseEntriesOf(ctx, { source: { table: SOURCE, id }, businessDate, reason });
  await purchasingTx(ctx).update(supplierReturns).set({ status: 'cancelled', cancelledAt: new Date(), cancelledBy: principalId(ctx.principal),
    cancelReason: reason, cancelEntryId: own?.id ?? null }).where(eq(supplierReturns.id, id));
  await settleOrders(ctx, orders);
  return {};
}

type HeaderRow = { id: string; number: string | null; partyId: string; businessDate: string; status: string; locationId: string;
  debitNoteNumber: string | null; total: string | null };

// Names for a page of returns.
async function named(ctx: Ctx, rows: readonly HeaderRow[]) {
  const places = await placeNames(ctx, rows.map((r) => r.locationId));
  const suppliers = await supplierNames(ctx, rows.map((r) => r.partyId));
  return rows.map((r) => ({ id: r.id, number: r.number, supplierId: r.partyId, supplierName: suppliers.get(r.partyId) ?? '',
    businessDate: r.businessDate, status: r.status as 'draft' | 'posted' | 'cancelled', locationId: r.locationId,
    locationName: places.get(r.locationId) ?? '', debitNoteNumber: r.debitNoteNumber,
    debitTotal: r.debitNoteNumber === null ? null : r.total as Money | null }));
}

/** GET /purchasing/returns (purchasing:read): newest first, a page at a time, the principal's own at `own` scope. */
export async function listReturnsPage(ctx: Ctx, input: In<typeof listSupplierReturns>): Promise<Out<typeof listSupplierReturns>> {
  const key = cursorOf(DATED_PAGE_KEY, input.after);
  const f = input.filter;
  const rows = await purchasingTx(ctx).select({ id: supplierReturns.id, number: supplierReturns.number, partyId: supplierReturns.partyId,
    businessDate: supplierReturns.businessDate, status: supplierReturns.status, locationId: supplierReturns.locationId,
    debitNoteNumber: supplierReturns.debitNoteNumber, total: supplierReturns.total, createdAt: supplierReturns.createdAt }).from(supplierReturns)
    .where(and(
      f.status === undefined ? undefined : eq(supplierReturns.status, f.status),
      f.supplierId === undefined ? undefined : eq(supplierReturns.partyId, f.supplierId),
      await listFilterOf(ctx, { number: supplierReturns.number, partyId: supplierReturns.partyId, date: supplierReturns.businessDate }, f),
      listScope(ctx, 'purchasing:read', supplierReturns.createdBy),
      after([supplierReturns.businessDate, supplierReturns.createdAt, supplierReturns.id], key && [key.date, key.at, key.id], 'desc'),
    )).orderBy(desc(supplierReturns.businessDate), desc(supplierReturns.createdAt), desc(supplierReturns.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, pageKey);
  return { items: await named(ctx, page), next };
}

type BilledOut = Out<typeof getSupplierReturn>['lines'][number]['billed'][number];

/** A draft's split as posting would make it today, or why it can't be worked out yet (§8). */
async function draftSplit(ctx: Ctx, lines: readonly Line[], receipt: ReadonlyMap<string, ReceiptLine>) {
  try {
    return { splits: await splitLines(ctx, lines, receivedBy(receipt), { forUpdate: false }), note: null };
  } catch (e) {
    if (e instanceof AppError) return { splits: null, note: e.message };
    throw e;
  }
}

/** GET /purchasing/returns/:id (purchasing:read): the return with its lines, each split into its unbilled part (what Goods
 * Received Not Billed gets back, the receipt line's rate × quantity) and its billed parts, and its debit note: worked out
 * on read while a draft, stored once posted. */
export async function getReturnById(ctx: Ctx, { id }: In<typeof getSupplierReturn>): Promise<Out<typeof getSupplierReturn>> {
  const r = await returnOf(ctx, id, 'purchasing:read');
  const [shown] = await named(ctx, [r]);
  const lines = await linesOf(ctx, id);
  // Its receipt lines in the reader's scope (E7): one they can't see shows no receipt number.
  const receipt = new Map((await receiptLinesFor(ctx, lines.map((l) => l.receiptLineId), { forUpdate: false })).map((x) => [x.id, x]));
  const labels = await itemLabels(ctx, lines.map((l) => l.itemId));
  const numbers = await batchOwners(ctx, lines.flatMap((l) => (l.picks as Picks).batches.map((b) => b.batchId)));
  const draft = r.status === 'draft' ? await draftSplit(ctx, lines, receipt) : null;
  const stored = r.status === 'draft' ? [] : await storedDebits(ctx, id);
  const billedOf = (lineId: string): BilledOut[] => (draft === null
    ? stored.filter((d) => d.lineId === lineId).map((d) => ({ billId: d.billId, billNumber: d.billNumber, billLineId: d.billLineId, qty: d.qty,
      rate: d.rate, gstRate: d.gstRate, taxable: d.taxable as Money, cgst: d.cgst as Money, sgst: d.sgst as Money, igst: d.igst as Money }))
    : (draft.splits?.find((s) => s.lineId === lineId)?.debits ?? []).map((d) => ({ billId: d.billId, billNumber: d.billNumber,
      billLineId: d.billLineId, qty: d.qty.toFixed(3), rate: d.rate, gstRate: d.gstRate, taxable: d.tax.taxable, cgst: d.tax.cgst,
      sgst: d.tax.sgst, igst: d.tax.igst })));
  const out = lines.map((l) => {
    const src = receipt.get(l.receiptLineId);
    const rate = l.rate ?? src?.rate ?? '0';
    const p = l.picks as Picks;
    const worked = draft?.splits?.find((s) => s.lineId === l.id);
    const unbilledQty = l.unbilledQty ?? worked?.unbilledQty.toFixed(3) ?? l.qty;
    return { id: l.id, lineNo: l.lineNo, receiptLineId: l.receiptLineId, receiptId: src?.receiptId ?? null, receiptNumber: src?.receiptNumber ?? null,
      orderLineId: src?.orderLineId ?? null, itemId: l.itemId, ...labelOf(labels.get(l.itemId)), ...(l.itemName === null ? {} : { name: l.itemName }), qty: l.qty,
      batches: p.batches.map((b) => ({ batchId: b.batchId, batchNo: numbers.get(b.batchId)?.batchNo ?? '', qty: b.qty })), serials: p.serials,
      rate, unbilledQty, unbilledValue: (l.unbilledValue ?? worked?.unbilledValue ?? roundMoney(dec(unbilledQty).times(dec(rate)))) as Money,
      billed: billedOf(l.id) };
  });
  const worked = draft?.splits === undefined || draft.splits === null ? null : debitTotals(draft.splits);
  const debitNote = r.status === 'draft'
    ? (worked === null ? null : { number: null, placeOfSupply: worked.placeOfSupply, taxable: worked.taxable, cgst: worked.cgst, sgst: worked.sgst,
      igst: worked.igst, roundOff: worked.roundOff, total: worked.total })
    : (r.debitNoteNumber === null ? null : { number: r.debitNoteNumber, placeOfSupply: r.placeOfSupply, taxable: r.taxable as Money,
      cgst: r.cgst as Money, sgst: r.sgst as Money, igst: r.igst as Money, roundOff: r.roundOff ?? '0.00', total: r.total as Money });
  const billNumbers = new Map(stored.map((d) => [d.billId, d.billNumber]));
  const applied = await creditApplicationsOf(ctx, SOURCE, id);
  // What a person applied elsewhere (RAD-275) is named too, so they know where to undo it: a bill by our number, an
  // expense or an opening bill by the supplier's.
  const elsewhere = applied.filter((a) => !billNumbers.has(a.documentId));
  const billIds = elsewhere.filter((a) => a.documentTable === 'purchase_bills').map((a) => a.documentId);
  for (const b of billIds.length === 0 ? [] : await purchasingTx(ctx).select({ id: purchaseBills.id, number: purchaseBills.number, owner: purchaseBills.createdBy })
    .from(purchaseBills).where(inArray(purchaseBills.id, billIds))) {
    if (ctx.can('purchasing:read', { owner: b.owner })) billNumbers.set(b.id, b.number ?? '');
  }
  const theirs = await supplierNumbers(ctx, elsewhere.filter((a) => a.documentTable !== 'purchase_bills').map((a) => a.documentId));
  const applications = applied.map((a) => ({ id: a.id, documentTable: a.documentTable, documentId: a.documentId,
    documentNumber: billNumbers.get(a.documentId) || theirs(a.documentTable, a.documentId), amount: a.amount, businessDate: a.businessDate, reversed: a.reversed }));
  return { ...(shown as NonNullable<typeof shown>), reason: r.reason, notes: r.notes, lines: out,
    unbilledValue: (r.unbilledValue ?? roundMoney(sumOf(out.map((l) => l.unbilledValue)))) as Money,
    debitNote, amountsNote: draft?.note ?? null, applications, cancelReason: r.cancelReason };
}
