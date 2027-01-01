// Purchase orders (M4-01, RAD-136; ADR-008 §1, §3, §4, §5, §12, §13): a supplier, its lines and their tax. A draft
// changes freely and is thrown away freely. Placing compares its total with GST with the placer's limit: within it, it's
// placed at once (numbered PO, last); above it, someone else holding purchasing:approve decides, and approving places
// it. A placed PO's lines may change, but a raise past what was approved or the placer's limit is refused
// (over_approved, the architect on RAD-136). It posts nothing to the books.
import { after, purchaseOrderLines, purchaseOrderTexts, purchaseOrders, purchasingTx } from '@radcore/db/purchasing';
import { listFilterOf, getCompanyProfile, getPartyById, holdPeriod, lockPeriod, partyNames } from '@radcore/lib-accounts';
import { dec, unitPriceString, type In, type Money, type Out } from '@radcore/lib-common';
import { lineTax, namingItem, placeOfSupply, totalsOf, type LineTax, type Totals } from '@radcore/lib-gst';
import {
  AppError, awaitingApproval, cursorOf, DATED_PAGE_KEY, defineSeries, insertOne, listScope, nextNumber, pageRows, rejectionOf, requestApproval, rowOf, today,
  withdrawPending, wrongStatus, type ApprovalSpec, type Ctx,
  resolvedTexts, aboutEach, readableIds } from '@radcore/lib-platform';
import { checkQuantity, itemLabels } from '@radcore/lib-stock';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type {
  cancelPurchaseOrder, closePurchaseOrder, createPurchaseOrder, deletePurchaseOrder, getPurchaseOrder, listPurchaseOrders, placePurchaseOrder,
  updatePurchaseOrder,
} from '../contract.ts';
import { orderLimitOf } from './order-limits.ts';
import { toBillOf } from './to-bill.ts';
import { linesBilled, linesReceived, receivedOf } from './received.ts';
import { at, labelOf, needCost, pageKey, sumOf, taxOrNote } from './shared.ts';
import { buyingFrom, supplierNames, supplierRateFor } from './suppliers.ts';

type Status = 'draft' | 'placed' | 'closed' | 'cancelled';
type LineIn = { itemId: string; qty: string; rate: string; foreignRate?: string | null };
type Currency = { currency?: string | null | undefined; fxRate?: string | null | undefined };
type Row = typeof purchaseOrders.$inferSelect;
type LineAmounts = Out<typeof getPurchaseOrder>['lines'][number]['amounts'];

/** The PO series (ADR-008 §3): PO/YY-YY/NNNNN, drawn as the last step of placing. */
export const ORDER_SERIES = defineSeries('purchasing.order', 'PO', { digits: 5, label: 'Purchase orders' });

/** The PO within the principal's scope for `key`, by its maker (ADR-008 §13), else not_found; locked when it's to change. */
async function orderOf(ctx: Ctx, id: string, key: string, forUpdate = false): Promise<Row> {
  const row = await rowOf(purchasingTx(ctx).select().from(purchaseOrders).where(eq(purchaseOrders.id, id)).limit(1), forUpdate,
    'There is no such purchase order');
  ctx.see(key, { owner: row.createdBy });
  return row;
}

/** An overseas supplier's order is in its currency, at a rate to the rupee; anyone else's is in rupees (D-001). */
function checkCurrency(supplier: { name: string; overseas: boolean; currency: string | null }, o: Currency): void {
  const has = o.currency != null && o.fxRate != null;
  const refuse = (code: 'currency_needed' | 'currency_not_taken', message: string) => {
    throw new AppError(code, message, [{ path: ['currency'], code, message }]);
  };
  if (supplier.overseas && !has) refuse('currency_needed', `${supplier.name} is overseas: give the order’s currency and its rate in rupees`);
  if (!supplier.overseas && (o.currency != null || o.fxRate != null)) refuse('currency_not_taken', `${supplier.name} is paid in rupees`);
  if (supplier.overseas && supplier.currency !== null && o.currency !== supplier.currency) {
    refuse('currency_not_taken', `${supplier.name} is paid in ${supplier.currency}`);
  }
}

/** The lines as they're kept: the rate in rupees, and beside it the rate as ordered where that was another currency. */
const inRupees = (o: Currency, lines: readonly LineIn[]): LineIn[] => lines.map((l, n) => {
  if (o.fxRate == null) return { ...l, foreignRate: null };
  const rupees = unitPriceString().safeParse(dec(l.rate).times(dec(o.fxRate)).toFixed(6));
  if (!rupees.success) {
    throw new AppError('rate_too_large', 'At this rate of exchange a line’s rate in rupees is too large',
      [{ path: ['lines', n, 'rate'], code: 'rate_too_large', message: 'Too large in rupees' }]);
  }
  return { ...l, rate: rupees.data, foreignRate: l.rate };
});

/** Each line's item exists, is switched on, and its quantity fits its unit (RC-162). */
async function checkLines(ctx: Ctx, lines: readonly LineIn[]): Promise<void> {
  const labels = await itemLabels(ctx, lines.map((l) => l.itemId));
  for (const [n, line] of lines.entries()) {
    const item = labels.get(line.itemId);
    if (item === undefined) {
      throw new AppError('unknown_item', 'One of these items doesn’t exist', [{ path: ['lines', n, 'itemId'], code: 'unknown', message: 'Choose an item' }]);
    }
    if (!item.active) {
      throw new AppError('item_inactive', `${item.name} is switched off`, [{ path: ['lines', n, 'itemId'], code: 'item_inactive', message: 'Choose an item that’s switched on' }]);
    }
    await checkQuantity(ctx, line.itemId, line.qty).catch(at(['lines', n, 'qty']));
  }
}

/** A draft's date: not after today (ADR-008 §4). The year and the period lock are judged when it's placed. */
function checkDraftDate(businessDate: string): void {
  if (businessDate > today()) {
    throw new AppError('date_in_future', 'The date is after today', [{ path: ['businessDate'], code: 'date_in_future', message: 'Use today or earlier' }]);
  }
}

type Priced = LineTax & { gstRate: string; gstRateSource: string };
/** A PO's tax, worked out by lib-gst as a sale's is (ADR-008 §5): the supplier sells, we buy, so the place of supply is
 * ours and the tax is CGST and SGST when the supplier is in our state, IGST otherwise. Refused while our profile isn't set
 * (`company_profile_incomplete`) or an item has no GST rate on the date (`no_gst_rate`). */
async function amountsOf(ctx: Ctx, supplier: { stateCode: string; gstin: string | null; composition: boolean }, on: string, lines: readonly LineIn[]):
  Promise<{ placeOfSupply: string; lines: Priced[]; totals: Totals }> {
  const { company } = await getCompanyProfile(ctx);
  if (company === null) {
    throw new AppError('company_profile_incomplete', 'Set the company’s GSTIN, address and state before placing a purchase order');
  }
  const place = placeOfSupply(supplier.stateCode, company.stateCode, null);
  const labels = await itemLabels(ctx, lines.map((l) => l.itemId));
  const priced: Priced[] = [];
  for (const [n, l] of lines.entries()) {
    const rate = await supplierRateFor(ctx, supplier, labels.get(l.itemId)?.hsn ?? '', on).catch(namingItem(labels.get(l.itemId)?.name)).catch(at(['lines', n, 'itemId']));
    priced.push({ ...lineTax({ ...l, discountPercent: '0', gstPercent: rate.rate }, place.intraState), gstRate: rate.rate, gstRateSource: rate.source });
  }
  return { placeOfSupply: place.state, lines: priced, totals: totalsOf(priced) };
}

const frozenHeader = (a: Awaited<ReturnType<typeof amountsOf>>) => ({ placeOfSupply: a.placeOfSupply, taxable: a.totals.taxable,
  cgst: a.totals.cgst, sgst: a.totals.sgst, igst: a.totals.igst, roundOff: a.totals.roundOff, total: a.totals.total });
const frozenLine = (l: Priced) => ({ gstRate: l.gstRate, gstRateSource: l.gstRateSource, taxable: l.taxable, cgst: l.cgst,
  sgst: l.sgst, igst: l.igst, lineTotal: l.lineTotal });

const linesOf = async (ctx: Ctx, id: string) => purchasingTx(ctx).select().from(purchaseOrderLines)
  .where(eq(purchaseOrderLines.orderId, id)).orderBy(asc(purchaseOrderLines.lineNo));

/** Writes a PO's lines afresh, numbered from 1 in the order sent, with their stored tax when it's placed. */
async function writeLines(ctx: Ctx, orderId: string, lines: readonly LineIn[], priced: readonly Priced[] | null): Promise<void> {
  const tx = purchasingTx(ctx);
  await tx.delete(purchaseOrderLines).where(eq(purchaseOrderLines.orderId, orderId));
  await tx.insert(purchaseOrderLines).values(lines.map((l, i) => {
    const p = priced?.[i];
    return { orderId, lineNo: i + 1, itemId: l.itemId, qty: l.qty, rate: l.rate, foreignRate: l.foreignRate ?? null, ...(p === undefined ? {} : frozenLine(p)) };
  }));
}

/** A PO's sections and notes in their places (RAD-228), read plain: they hold no cost. */
const orderTexts = async (ctx: Ctx, orderId: string) => (await purchasingTx(ctx).select({ afterLine: purchaseOrderTexts.afterLine,
  kind: purchaseOrderTexts.kind, text: purchaseOrderTexts.text }).from(purchaseOrderTexts).where(eq(purchaseOrderTexts.orderId, orderId))
  .orderBy(asc(purchaseOrderTexts.afterLine), asc(purchaseOrderTexts.seq))).map((t) => ({ ...t, kind: t.kind as 'section' | 'note' }));

/** Writes a PO's sections and notes afresh, after its lines: they never touch the amounts, the approval's version or a receipt. */
async function writeTexts(ctx: Ctx, orderId: string, texts: In<typeof createPurchaseOrder>['texts'], lineCount: number): Promise<void> {
  const tx = purchasingTx(ctx);
  const rows = await resolvedTexts(texts, () => orderTexts(ctx, orderId), lineCount);
  await tx.delete(purchaseOrderTexts).where(eq(purchaseOrderTexts.orderId, orderId));
  if (rows.length > 0) await tx.insert(purchaseOrderTexts).values(rows.map((r) => ({ orderId, ...r })));
}

/** What the approver sees and approves (RAD-38): the supplier, the date and the lines, and their total with GST. */
type Version = { supplierId: string; businessDate: string; lines: { itemId: string; qty: string; rate: string; foreignRate?: string | null }[];
  total: string | null; currency?: string; fxRate?: string | null };

/** The PO approval's spec (ADR-008 §5): kind purchase-order, under purchasing:approve. Approving places the PO, which
 * checks its date against the year and the period lock, so it declares lockFirst (the architect on RAD-136). */
export const orderApproval: ApprovalSpec<Version> = {
  kind: 'purchase-order',
  guard: (ctx) => needCost(ctx, 'approve a purchase order'),
  table: 'purchase_orders',
  parts: ['purchase_order_lines'],
  async version(ctx, id, { forUpdate }) {
    const q = purchasingTx(ctx).select().from(purchaseOrders).where(eq(purchaseOrders.id, id)).limit(1);
    const [o] = forUpdate ? await q.for('update') : await q;
    // Its maker asks (purchasing:write) and someone else decides (purchasing:approve); outside both, there's no such PO.
    // Its status isn't part of it: approving places it, which changes no figure approved (ADR-001 §8b), and approved()
    // refuses one no longer a draft.
    if (o === undefined) return null;
    if (!ctx.can('purchasing:write', { owner: o.createdBy }) && !ctx.can('purchasing:approve', { owner: o.createdBy })) return null;
    // A rupee order's version names no currency, so one already waiting keeps its hash.
    const lines = (await linesOf(ctx, id)).map((l) => ({ itemId: l.itemId, qty: l.qty, rate: l.rate,
      ...(o.currency === null ? {} : { foreignRate: l.foreignRate }) }));
    // It refuses nothing: the approver's queue reads it for every request, and approving re-checks (approved()). A total
    // that can't be worked out now hashes as null, so approving answers version_changed.
    const supplier = await getPartyById(ctx, { id: o.partyId });
    const amounts = await amountsOf(ctx, supplier, o.businessDate, lines).catch(() => null);
    return { supplierId: o.partyId, businessDate: o.businessDate, lines, total: amounts?.totals.total ?? null,
      ...(o.currency === null ? {} : { currency: o.currency, fxRate: o.fxRate }) };
  },
  async about(ctx, rows) {
    const made = await purchasingTx(ctx).select({ id: purchaseOrders.id, owner: purchaseOrders.createdBy }).from(purchaseOrders)
      .where(inArray(purchaseOrders.id, rows.map((r) => r.recordId)));
    const names = await partyNames(ctx, rows.map((r) => r.version.supplierId));
    return aboutEach(rows, readableIds(made, (owner) => ctx.can('purchasing:read', { owner })), (v) => ({ name: names.get(v.supplierId) ?? null, date: v.businessDate,
      amount: ctx.can('cost:read') && v.total !== null ? v.total : null }));
  },
  // The period's locks first, before the engine locks the PO (ADR-006 §1, the auditor on #340), refusing nothing: a
  // reject goes through whatever the period says, and approved() checks the date under the same locks.
  async lockFirst(ctx) {
    await lockPeriod(ctx);
  },
  async approved(ctx, id) {
    await place(ctx, await orderOf(ctx, id, 'purchasing:approve', true), true);
  },
  // A refused one stays a draft: its maker changes it or lets it be.
};

/** Places a locked draft: its date against the year and the period lock, its supplier and lines again, its tax stored,
 * then its number drawn last. `approved`: by the approval's decision, which records what it approved. */
async function place(ctx: Ctx, o: Row, approved: boolean): Promise<string> {
  if (o.status !== 'draft') throw wrongStatus('purchase order', o.status, 'placed');
  await holdPeriod(ctx, o.businessDate);
  const supplier = await buyingFrom(ctx, o.partyId);
  checkCurrency(supplier, o);
  const lines = await linesOf(ctx, o.id);
  await checkLines(ctx, lines);
  const amounts = await amountsOf(ctx, supplier, o.businessDate, lines);
  // Each line keeps its id; its tax is stored beside it (the lines are numbered from 1 in order, as linesOf reads them).
  for (const [i, l] of amounts.lines.entries()) {
    await purchasingTx(ctx).update(purchaseOrderLines).set(frozenLine(l))
      .where(and(eq(purchaseOrderLines.orderId, o.id), eq(purchaseOrderLines.lineNo, i + 1)));
  }
  const number = await nextNumber(ctx, ORDER_SERIES, o.businessDate);
  await purchasingTx(ctx).update(purchaseOrders).set({ ...frozenHeader(amounts), status: 'placed', number,
    ...(approved ? { approvedTotal: amounts.totals.total } : {}) }).where(eq(purchaseOrders.id, o.id));
  return number;
}

/** GET /purchasing/orders (purchasing:read): newest first, a page at a time, the principal's own where that's their scope. */
export async function listOrdersPage(ctx: Ctx, input: In<typeof listPurchaseOrders>): Promise<Out<typeof listPurchaseOrders>> {
  const key = cursorOf(DATED_PAGE_KEY, input.after);
  const rows = await purchasingTx(ctx).select({ id: purchaseOrders.id, number: purchaseOrders.number, partyId: purchaseOrders.partyId,
    businessDate: purchaseOrders.businessDate, expectedBy: purchaseOrders.expectedBy, status: purchaseOrders.status, total: purchaseOrders.total,
    createdAt: purchaseOrders.createdAt }).from(purchaseOrders).where(and(
    input.filter.status === undefined ? undefined : eq(purchaseOrders.status, input.filter.status),
    input.filter.supplierId === undefined ? undefined : eq(purchaseOrders.partyId, input.filter.supplierId),
    await listFilterOf(ctx, { number: purchaseOrders.number, partyId: purchaseOrders.partyId, date: purchaseOrders.businessDate }, input.filter),
    listScope(ctx, 'purchasing:read', purchaseOrders.createdBy),
    after([purchaseOrders.businessDate, purchaseOrders.createdAt, purchaseOrders.id], key && [key.date, key.at, key.id], 'desc'),
  )).orderBy(desc(purchaseOrders.businessDate), desc(purchaseOrders.createdAt), desc(purchaseOrders.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, pageKey);
  const names = await supplierNames(ctx, page.map((r) => r.partyId));
  const waiting = await awaitingApproval(ctx, orderApproval, page.map((r) => r.id));
  return {
    items: page.map((r) => ({ id: r.id, number: r.number, supplierId: r.partyId, supplierName: names.get(r.partyId) ?? '',
      businessDate: r.businessDate, expectedBy: r.expectedBy, status: r.status as Status, total: r.total as Money | null,
      awaitingApproval: waiting.has(r.id) })),
    next,
  };
}

/** GET /purchasing/orders/:id (purchasing:read): with its lines, a draft's tax worked out now, a placed one's as stored. */
export async function getOrderById(ctx: Ctx, { id }: In<typeof getPurchaseOrder>): Promise<Out<typeof getPurchaseOrder>> {
  const o = await orderOf(ctx, id, 'purchasing:read');
  const lines = await linesOf(ctx, id);
  const supplier = await getPartyById(ctx, { id: o.partyId });
  const labels = await itemLabels(ctx, lines.map((l) => l.itemId));
  const none = { cgst: null, sgst: null, igst: null };
  let header: Out<typeof getPurchaseOrder>['amounts'];
  let lineAmounts: LineAmounts[];
  if (o.status === 'draft') {
    const worked = await taxOrNote(amountsOf(ctx, supplier, o.businessDate, lines));
    if ('note' in worked) {
      const taxed = lines.map((l) => lineTax({ ...l, discountPercent: '0', gstPercent: '0' }, true).taxable);
      header = { placeOfSupply: null, taxable: sumOf(taxed).toFixed(2), ...none, roundOff: null, total: null, note: worked.note };
      lineAmounts = taxed.map((taxable) => ({ gstRate: null, gstRateSource: null, taxable, ...none, lineTotal: null }));
    } else {
      header = { ...frozenHeader(worked), note: null };
      lineAmounts = worked.lines.map(frozenLine);
    }
  } else {
    header = { placeOfSupply: o.placeOfSupply, taxable: o.taxable ?? '0.00', cgst: o.cgst, sgst: o.sgst, igst: o.igst, roundOff: o.roundOff,
      total: o.total, note: null };
    lineAmounts = lines.map((l) => ({ gstRate: l.gstRate, gstRateSource: l.gstRateSource, taxable: l.taxable ?? '0.00', cgst: l.cgst,
      sgst: l.sgst, igst: l.igst, lineTotal: l.lineTotal }));
  }
  const waiting = await awaitingApproval(ctx, orderApproval, [id]);
  const got = await receivedOf(ctx, lines.map((l) => l.id), { drafts: false });
  const asked = await receivedOf(ctx, lines.map((l) => l.id), { drafts: true });
  const open = await toBillOf(ctx, lines.map((l) => l.id));
  return {
    id: o.id, number: o.number, supplierId: o.partyId, supplierName: supplier.name, businessDate: o.businessDate, expectedBy: o.expectedBy,
    status: o.status as Status, total: o.total as Money | null, awaitingApproval: waiting.has(id), currency: o.currency, fxRate: o.fxRate, notes: o.notes, amounts: header,
    texts: await orderTexts(ctx, id),
    approvedTotal: o.approvedTotal as Money | null, closedReason: o.closeReason, rejection: o.status === 'draft' ? await rejectionOf(ctx, orderApproval, id) : null,
    // What has come in against each line: its posted receipts' received quantities, accepted and rejected (M4-02).
    lines: lines.map((l, i) => ({ id: l.id, lineNo: l.lineNo, itemId: l.itemId, qty: l.qty, rate: l.rate, foreignRate: l.foreignRate, ...labelOf(labels.get(l.itemId)),
      received: (got.get(l.id) ?? dec('0')).toFixed(3),
      toReceive: dec(l.qty).minus(asked.get(l.id) ?? dec('0')).gt(0) ? dec(l.qty).minus(asked.get(l.id) ?? dec('0')).toFixed(3) : '0.000', toBill: open.get(l.id) ?? [],
      amounts: lineAmounts[i] ?? { gstRate: null, gstRateSource: null, taxable: '0.00', ...none, lineTotal: null } })),
  };
}

/** POST /purchasing/orders (purchasing:write): a new draft. */
export async function addOrder(ctx: Ctx, input: In<typeof createPurchaseOrder>): Promise<Out<typeof createPurchaseOrder>> {
  needCost(ctx, 'set purchase prices');
  checkDraftDate(input.businessDate);
  checkCurrency(await buyingFrom(ctx, input.supplierId), input);
  await checkLines(ctx, input.lines);
  const row = await insertOne(purchasingTx(ctx).insert(purchaseOrders).values({ partyId: input.supplierId, businessDate: input.businessDate,
    expectedBy: input.expectedBy, notes: input.notes, currency: input.currency ?? null, fxRate: input.fxRate ?? null }).returning({ id: purchaseOrders.id }));
  await writeLines(ctx, row.id, inRupees(input, input.lines), null);
  await writeTexts(ctx, row.id, input.texts, input.lines.length);
  return { id: row.id };
}

/** PUT /purchasing/orders/:id (purchasing:write): a draft rewritten whole, or a placed PO's lines changed (ADR-008 §5). */
export async function changeOrder(ctx: Ctx, { id, ...input }: In<typeof updatePurchaseOrder>): Promise<Out<typeof updatePurchaseOrder>> {
  needCost(ctx, 'change purchase prices');
  const o = await orderOf(ctx, id, 'purchasing:write', true);
  if (o.status !== 'draft' && o.status !== 'placed') throw wrongStatus('purchase order', o.status, 'changed');
  checkDraftDate(input.businessDate);
  await checkLines(ctx, input.lines);
  if (o.status === 'draft') {
    checkCurrency(await buyingFrom(ctx, input.supplierId), input);
    await purchasingTx(ctx).update(purchaseOrders).set({ partyId: input.supplierId, businessDate: input.businessDate, expectedBy: input.expectedBy,
      notes: input.notes, currency: input.currency ?? null, fxRate: input.fxRate ?? null }).where(eq(purchaseOrders.id, id));
    await writeLines(ctx, id, inRupees(input, input.lines), null);
    await writeTexts(ctx, id, input.texts, input.lines.length);
    return {};
  }
  // A placed PO keeps its supplier, date, currency and rate of exchange: its number and any approval were given for them
  // (the auditor on #333), and goods already in were valued at that rate (D-001).
  const sameRate = input.fxRate == null ? o.fxRate === null : o.fxRate !== null && dec(input.fxRate).eq(dec(o.fxRate));
  const changed = input.supplierId !== o.partyId ? 'supplierId' : input.businessDate !== o.businessDate ? 'businessDate'
    : (input.currency ?? null) !== o.currency ? 'currency' : sameRate ? null : 'fxRate';
  if (changed !== null) {
    throw new AppError('fixed_once_placed', 'A placed purchase order keeps its supplier, date, currency and rate: close it short and raise another',
      [{ path: [changed], code: 'fixed_once_placed', message: 'This can’t change once placed' }]);
  }
  // No line below what has come in against it, nor a line receipts name removed or turned into another item (po_received).
  await checkReceived(ctx, id, input.lines);
  const supplier = await buyingFrom(ctx, o.partyId);
  const lines = inRupees(input, input.lines);
  const amounts = await amountsOf(ctx, supplier, o.businessDate, lines);
  const now = dec(o.total ?? '0');
  const next = dec(amounts.totals.total);
  // A raise commits spend now, so it's the editor's call: it must stay under the editor's limit or within what an approval
  // was given for. Past both, it's refused; lowering it, or a change within that, saves. A low-limit editor
  // can't raise a manager's PO up to the manager's limit (the architect on RAD-136, 18:05).
  const limit = dec(await orderLimitOf(ctx));
  const approved = o.approvedTotal !== null && next.lte(dec(o.approvedTotal));
  if (next.gt(now) && !approved && next.gte(limit)) {
    throw new AppError('over_approved', 'This raises the purchase order past what was approved: put the extra goods on a new purchase order',
      [{ path: ['lines'], code: 'over_approved', message: `The total would be ${amounts.totals.total}` }]);
  }
  await purchasingTx(ctx).update(purchaseOrders).set({ expectedBy: input.expectedBy, notes: input.notes, currency: input.currency ?? null,
    fxRate: input.fxRate ?? null, ...frozenHeader(amounts) })
    .where(eq(purchaseOrders.id, id));
  await placedLines(ctx, id, lines, amounts.lines);
  await writeTexts(ctx, id, input.texts, input.lines.length);
  return {};
}

/** A placed PO's change keeps what has come in (M4-02): line n of the change is line n of the PO, which its receipts
 * name, so none goes below its received quantity, nor is removed or given another item while a receipt names it. */
async function checkReceived(ctx: Ctx, id: string, lines: readonly LineIn[]): Promise<void> {
  const now = await linesOf(ctx, id);
  const got = await receivedOf(ctx, now.map((l) => l.id), { drafts: false });
  const named = await linesReceived(ctx, now.map((l) => l.id));
  const billed = await linesBilled(ctx, now.map((l) => l.id));
  for (const [i, l] of now.entries()) {
    const next = lines[i];
    if (named.has(l.id) && (next === undefined || next.itemId !== l.itemId)) {
      throw new AppError('po_received', 'Goods have come in on this line, so it stays: lower it to what came, or close the order short',
        [{ path: ['lines', next === undefined ? now.length - 1 : i], code: 'po_received', message: 'A receipt names this line' }]);
    }
    if (billed.has(l.id) && (next === undefined || next.itemId !== l.itemId)) {
      throw new AppError('po_billed', 'A supplier’s bill names this line, so it stays: lower it, or close the order short',
        [{ path: ['lines', next === undefined ? now.length - 1 : i], code: 'po_billed', message: 'A bill names this line' }]);
    }
    if (next !== undefined && dec(next.qty).lt(got.get(l.id) ?? dec('0'))) {
      throw new AppError('po_received', `${(got.get(l.id) ?? dec('0')).toFixed()} of this line have come in already`,
        [{ path: ['lines', i, 'qty'], code: 'po_received', message: 'Not below what has come in' }]);
    }
  }
}

/** A placed PO's lines changed in place, by line number, so the receipt lines that name them still do; lines added are
 * inserted after, and lines dropped (none a receipt names, checkReceived) deleted. */
async function placedLines(ctx: Ctx, orderId: string, lines: readonly LineIn[], priced: readonly Priced[]): Promise<void> {
  const tx = purchasingTx(ctx);
  const now = await linesOf(ctx, orderId);
  for (const [i, l] of lines.entries()) {
    const values = { itemId: l.itemId, qty: l.qty, rate: l.rate, foreignRate: l.foreignRate ?? null, ...(priced[i] === undefined ? {} : frozenLine(priced[i])) };
    const at = now[i];
    if (at === undefined) await tx.insert(purchaseOrderLines).values({ orderId, lineNo: i + 1, ...values });
    else await tx.update(purchaseOrderLines).set(values).where(eq(purchaseOrderLines.id, at.id));
  }
  for (const gone of now.slice(lines.length)) await tx.delete(purchaseOrderLines).where(eq(purchaseOrderLines.id, gone.id));
}

/** DELETE /purchasing/orders/:id (purchasing:write): a draft thrown away, any request for its approval closed first. */
export async function dropOrder(ctx: Ctx, { id }: In<typeof deletePurchaseOrder>): Promise<Out<typeof deletePurchaseOrder>> {
  const o = await orderOf(ctx, id, 'purchasing:write', true);
  if (o.status !== 'draft') throw wrongStatus('purchase order', o.status, 'deleted: cancel it instead');
  await withdrawPending(ctx, orderApproval, id);
  await purchasingTx(ctx).delete(purchaseOrders).where(eq(purchaseOrders.id, id));
  return {};
}

/** POST /purchasing/orders/:id/place (purchasing:write): at once within the placer's limit, else by asking for approval. */
export async function placeOrder(ctx: Ctx, { id }: In<typeof placePurchaseOrder>): Promise<Out<typeof placePurchaseOrder>> {
  needCost(ctx, 'place a purchase order');
  // ADR-006 §1: the period first, so read the draft's date unlocked, hold the period, then lock the PO and look again.
  const seen = await orderOf(ctx, id, 'purchasing:write');
  if (seen.status !== 'draft') throw wrongStatus('purchase order', seen.status, 'placed');
  await holdPeriod(ctx, seen.businessDate);
  const o = await orderOf(ctx, id, 'purchasing:write', true);
  if (o.status !== 'draft') throw wrongStatus('purchase order', o.status, 'placed');
  const supplier = await buyingFrom(ctx, o.partyId);
  checkCurrency(supplier, o);
  const lines = await linesOf(ctx, id);
  await checkLines(ctx, lines);
  const amounts = await amountsOf(ctx, supplier, o.businessDate, lines);
  if (dec(amounts.totals.total).lt(dec(await orderLimitOf(ctx)))) {
    return { status: 'placed', number: await place(ctx, o, false), approvalId: null, versionHash: null };
  }
  const asked = await requestApproval(ctx, orderApproval, id);
  return { status: 'pending_approval', number: null, approvalId: asked.id, versionHash: asked.versionHash };
}

/** POST /purchasing/orders/:id/close (purchasing:write): a placed PO closed short, with the reason. */
export async function closeOrder(ctx: Ctx, { id, reason }: In<typeof closePurchaseOrder>): Promise<Out<typeof closePurchaseOrder>> {
  const o = await orderOf(ctx, id, 'purchasing:write', true);
  if (o.status !== 'placed') throw wrongStatus('purchase order', o.status, 'closed');
  await purchasingTx(ctx).update(purchaseOrders).set({ status: 'closed', closeReason: reason }).where(eq(purchaseOrders.id, id));
  return {};
}

/** POST /purchasing/orders/:id/cancel (purchasing:write): a draft or placed PO cancelled, while nothing has come in. */
export async function cancelOrder(ctx: Ctx, { id, reason }: In<typeof cancelPurchaseOrder>): Promise<Out<typeof cancelPurchaseOrder>> {
  const o = await orderOf(ctx, id, 'purchasing:write', true);
  if (o.status !== 'draft' && o.status !== 'placed') throw wrongStatus('purchase order', o.status, 'cancelled');
  // Cancelled only while nothing has come in against it (M4-02): once goods have, it's closed short instead.
  const got = await receivedOf(ctx, (await linesOf(ctx, id)).map((l) => l.id), { drafts: false });
  if ([...got.values()].some((q) => q.gt(0))) {
    throw new AppError('po_received', 'Goods have come in against this purchase order: close it short instead');
  }
  if (o.status === 'draft') await withdrawPending(ctx, orderApproval, id);
  await purchasingTx(ctx).update(purchaseOrders).set({ status: 'cancelled', closeReason: reason }).where(eq(purchaseOrders.id, id));
  return {};
}
