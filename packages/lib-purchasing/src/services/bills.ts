// Purchase bills (M4-03, RAD-138; ADR-008 §4, §7, §7a): a supplier's own invoice entered as a draft, with its file,
// the supplier's number, date and GSTIN as printed, its goods lines (each a PO line) and its charges. The duplicate
// check is the database's unique index, over every bill not cancelled. A draft's tax is worked out on read, from its own
// lines at the rates in force on the supplier's invoice date (RC-056), and how each line stands against its PO rate.
// Posting, the three-way match against receipts and the approval join with M4-02's goods receipts (RAD-138 PR 3).
import { after, goodsReceiptLines, purchaseBillLines, purchaseBillTexts, purchaseBills, purchaseOrderLines, purchasingTx, searchWords } from '@radcore/db/purchasing';
import { vDocumentPaid } from '@radcore/db/views';
import { categoryPairs, defaultTdsSection, listFilterOf, getPartyById, paidOf, paymentStatusOf, paymentStatusWhere, receiptsApplied } from '@radcore/lib-accounts';
import { dec, roundMoney, type In, type Money, type Out } from '@radcore/lib-common';
import {
  AppError, awaitingApproval, cursorOf, DATED_PAGE_KEY, insertOne, listScope, pageRows, withdrawPending, wrongStatus, type Ctx,
  resolvedTexts,
} from '@radcore/lib-platform';
import { itemLabels, jobWorkLinesFor } from '@radcore/lib-stock';
import { and, asc, desc, eq, exists, gt, isNull, or } from 'drizzle-orm';
import { FREE_ITEM } from '../contract/bills.ts';
import type { createPurchaseBill, deletePurchaseBill, getPurchaseBill, listPurchaseBills, previewPurchaseBill, updatePurchaseBill } from '../contract.ts';
import {
  amountsOf, BILL_TOLERANCE, billOf, chargesPast, checkDraft, checkStated, holdJobWork, holdOrders, jobWorkLineIdsOf, linesOf, overPoRate, pastTolerance,
  poLineIdsOf, poLinesOf, type BillIn, type BillOut, type LineAmounts, type LineIn, type Status,
} from './bill-checks.ts';
import { receiptLinesFor } from './receipt-lines.ts';
import { billApproval } from './bill-post.ts';
import { labelOf, needCost, pageKey, sumOf, taxOrNote } from './shared.ts';
import { buyingFrom, supplierNames } from './suppliers.ts';

/** Writes a draft's lines afresh, numbered from 1 in the order sent; a goods line takes its PO line's item, a job
 * worker's charge its receipt line's made item. */
async function writeLines(ctx: Ctx, billId: string, lines: readonly LineIn[], { po, made, sections }: Checked): Promise<void> {
  const tx = purchasingTx(ctx);
  await tx.delete(purchaseBillLines).where(eq(purchaseBillLines.billId, billId));
  await tx.insert(purchaseBillLines).values(lines.map((l, i) => {
    const at = { billId, lineNo: i + 1, kind: l.kind };
    if (l.kind === 'goods') {
      return { ...at, poLineId: l.poLineId, receiptLineId: l.receiptLineId, itemId: po.get(l.poLineId)?.itemId ?? '', qty: l.qty, rate: l.rate };
    }
    if (l.kind === 'job_work') {
      return { ...at, jobWorkReceiptLineId: l.jobWorkReceiptLineId, itemId: made.get(l.jobWorkReceiptLineId)?.madeItemId ?? '', qty: l.qty,
        rate: l.rate, hsn: l.hsn, tdsSectionId: sections[i] ?? null };
    }
    return { ...at, charge: l.charge, description: l.description, hsn: l.hsn, amount: l.amount, expenseCategoryId: l.expenseCategoryId ?? null,
      expenseAccountId: l.expenseAccountId ?? null, tdsSectionId: sections[i] ?? null };
  }));
}
type Checked = Awaited<ReturnType<typeof checkDraft>>;

/** A bill's sections and notes in their places (RAD-228), read plain: they hold no cost. */
const billTexts = async (ctx: Ctx, billId: string) => (await purchasingTx(ctx).select({ afterLine: purchaseBillTexts.afterLine,
  kind: purchaseBillTexts.kind, text: purchaseBillTexts.text }).from(purchaseBillTexts).where(eq(purchaseBillTexts.billId, billId))
  .orderBy(asc(purchaseBillTexts.afterLine), asc(purchaseBillTexts.seq))).map((t) => ({ ...t, kind: t.kind as 'section' | 'note' }));

/** Writes a draft's sections and notes afresh; the database lets only a draft's change (guard_document_line). */
async function writeTexts(ctx: Ctx, billId: string, texts: BillIn['texts'], lineCount: number): Promise<void> {
  const tx = purchasingTx(ctx);
  const rows = await resolvedTexts(texts, () => billTexts(ctx, billId), lineCount);
  await tx.delete(purchaseBillTexts).where(eq(purchaseBillTexts.billId, billId));
  if (rows.length > 0) await tx.insert(purchaseBillTexts).values(rows.map((r) => ({ billId, ...r })));
}

const header = (b: BillIn) => ({ partyId: b.supplierId, businessDate: b.businessDate, supplierInvoiceNumber: b.supplierInvoiceNumber,
  supplierInvoiceDate: b.supplierInvoiceDate, supplierGstin: b.supplierGstin, statedTotal: b.statedTotal, fileId: b.fileId, notes: b.notes });

/** POST /purchasing/bills (bills:write): a new draft. */
export async function addBill(ctx: Ctx, input: In<typeof createPurchaseBill>): Promise<Out<typeof createPurchaseBill>> {
  needCost(ctx, 'enter a supplier bill');
  await holdOrders(ctx, poLineIdsOf(input.lines));
  await holdJobWork(ctx, jobWorkLineIdsOf(input.lines));
  const checked = await checkDraft(ctx, input);
  const row = await insertOne(purchasingTx(ctx).insert(purchaseBills).values(header(input)).returning({ id: purchaseBills.id }));
  await writeLines(ctx, row.id, input.lines, checked);
  await writeTexts(ctx, row.id, input.texts, input.lines.length);
  return { id: row.id };
}

/** PUT /purchasing/bills/:id (bills:write): a draft rewritten whole. */
export async function changeBill(ctx: Ctx, { id, ...input }: In<typeof updatePurchaseBill>): Promise<Out<typeof updatePurchaseBill>> {
  needCost(ctx, 'change a supplier bill');
  // §12: the draft read unlocked to learn the POs it names now, then those and the new ones locked, then the bill.
  const seen = await billOf(ctx, id, 'bills:write');
  if (seen.status !== 'draft') throw wrongStatus('bill', seen.status, 'changed');
  const named = await purchasingTx(ctx).select({ id: purchaseBillLines.poLineId, jobWork: purchaseBillLines.jobWorkReceiptLineId })
    .from(purchaseBillLines).where(eq(purchaseBillLines.billId, id));
  await holdOrders(ctx, [...named.flatMap((l) => (l.id === null ? [] : [l.id])), ...poLineIdsOf(input.lines)]);
  await holdJobWork(ctx, [...named.flatMap((l) => (l.jobWork === null ? [] : [l.jobWork])), ...jobWorkLineIdsOf(input.lines)]);
  const b = await billOf(ctx, id, 'bills:write', true);
  if (b.status !== 'draft') throw wrongStatus('bill', b.status, 'changed');
  const checked = await checkDraft(ctx, input);
  await purchasingTx(ctx).update(purchaseBills).set(header(input)).where(eq(purchaseBills.id, id));
  await writeLines(ctx, id, input.lines, checked);
  await writeTexts(ctx, id, input.texts, input.lines.length);
  return {};
}

/** DELETE /purchasing/bills/:id (bills:write): a draft thrown away. */
export async function dropBill(ctx: Ctx, { id }: In<typeof deletePurchaseBill>): Promise<Out<typeof deletePurchaseBill>> {
  const b = await billOf(ctx, id, 'bills:write', true);
  if (b.status !== 'draft') throw wrongStatus('bill', b.status, 'deleted: cancel it instead');
  // A pending request goes with it, superseded, as a purchase order's does (the architect on RAD-114).
  await withdrawPending(ctx, billApproval, id);
  await purchasingTx(ctx).delete(purchaseBills).where(eq(purchaseBills.id, id));
  return {};
}

/** A posted bill's total less what's been paid on it; null while a draft or once cancelled. */
const openOf = (status: string, total: string | null, paid: string | null): Money | null =>
  (status !== 'posted' || total === null ? null : roundMoney(dec(total).minus(dec(paid ?? '0'))));

/** GET /purchasing/bills (purchasing:read): newest first, a page at a time, the principal's own where that's their scope. */
export async function listBillsPage(ctx: Ctx, input: In<typeof listPurchaseBills>): Promise<Out<typeof listPurchaseBills>> {
  const key = cursorOf(DATED_PAGE_KEY, input.after);
  const is = paymentStatusWhere(purchaseBills.owed);
  const searched = { number: purchaseBills.number, partyId: purchaseBills.partyId, date: purchaseBills.businessDate };
  const { search, dates } = input.filter;
  const rows = await purchasingTx(ctx).select({ is, id: purchaseBills.id, number: purchaseBills.number, partyId: purchaseBills.partyId,
    businessDate: purchaseBills.businessDate, status: purchaseBills.status, supplierInvoiceNumber: purchaseBills.supplierInvoiceNumber,
    supplierInvoiceDate: purchaseBills.supplierInvoiceDate, total: purchaseBills.total, owed: purchaseBills.owed, createdAt: purchaseBills.createdAt,
    paid: vDocumentPaid.paid })
    // What's been paid on each, from lib-accounts' allocations through their view (ADR-001 §2, the architect on RAD-143).
    .from(purchaseBills).leftJoin(vDocumentPaid, and(eq(vDocumentPaid.documentTable, 'purchase_bills'), eq(vDocumentPaid.documentId, purchaseBills.id)))
    .where(and(
      input.filter.status === undefined ? undefined : eq(purchaseBills.status, input.filter.status),
      // Posted, with its total above what's been paid on it: the bills a payment out can still be applied to.
      // What's owed is the invoice less its TDS (the architect on RAD-158), as allocations read it.
      input.filter.open === true ? and(eq(purchaseBills.status, 'posted'), or(and(isNull(vDocumentPaid.paid), gt(purchaseBills.owed, '0')),
        gt(purchaseBills.owed, vDocumentPaid.paid))) : undefined,
      input.filter.paymentStatus === undefined ? undefined : and(eq(purchaseBills.status, 'posted'), is[input.filter.paymentStatus]),
      input.filter.supplierId === undefined ? undefined : eq(purchaseBills.partyId, input.filter.supplierId),
      // A bill is also found by the supplier's own bill number.
      or(await listFilterOf(ctx, searched, { search }), searchWords([purchaseBills.supplierInvoiceNumber], search)),
      await listFilterOf(ctx, searched, { dates }),
      // The bills with a line on one of this order's lines.
      input.filter.orderId === undefined ? undefined : exists(purchasingTx(ctx).select({ one: purchaseBillLines.id }).from(purchaseBillLines)
        .innerJoin(purchaseOrderLines, eq(purchaseOrderLines.id, purchaseBillLines.poLineId))
        .where(and(eq(purchaseBillLines.billId, purchaseBills.id), eq(purchaseOrderLines.orderId, input.filter.orderId)))),
      // The bills with a line on one of this receipt's lines.
      input.filter.receiptId === undefined ? undefined : exists(purchasingTx(ctx).select({ one: purchaseBillLines.id }).from(purchaseBillLines)
        .innerJoin(goodsReceiptLines, eq(goodsReceiptLines.id, purchaseBillLines.receiptLineId))
        .where(and(eq(purchaseBillLines.billId, purchaseBills.id), eq(goodsReceiptLines.receiptId, input.filter.receiptId)))),
      listScope(ctx, 'purchasing:read', purchaseBills.createdBy),
      after([purchaseBills.businessDate, purchaseBills.createdAt, purchaseBills.id], key && [key.date, key.at, key.id], 'desc'),
    )).orderBy(desc(purchaseBills.businessDate), desc(purchaseBills.createdAt), desc(purchaseBills.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, pageKey);
  const names = await supplierNames(ctx, page.map((r) => r.partyId));
  const waiting = await awaitingApproval(ctx, billApproval, page.map((r) => r.id));
  return {
    items: page.map((r) => ({ id: r.id, number: r.number, supplierId: r.partyId, supplierName: names.get(r.partyId) ?? '',
      businessDate: r.businessDate, status: r.status as Status, supplierInvoiceNumber: r.supplierInvoiceNumber,
      supplierInvoiceDate: r.supplierInvoiceDate, total: r.total as Money | null,
      awaitingApproval: waiting.has(r.id), open: openOf(r.status, r.owed, r.paid),
      paymentStatus: paymentStatusOf(r.status, r.is) })),
    next,
  };
}

/** A draft's tax, worked out now from its lines; where it can't be, the taxable values alone and why. */
async function draftAmounts(ctx: Ctx, supplier: Parameters<typeof amountsOf>[1], on: string, lines: Parameters<typeof amountsOf>[3]) {
  const none = { cgst: null, sgst: null, igst: null };
  const worked = await taxOrNote(amountsOf(ctx, supplier, on, lines));
  if ('note' in worked) {
    const taxable = lines.map((l) => (l.kind !== 'charge' ? roundMoney(dec(l.qty ?? '0').times(dec(l.rate ?? '0'))) : roundMoney(l.amount ?? '0')));
    const amounts: BillOut['amounts'] = { placeOfSupply: null, taxable: roundMoney(sumOf(taxable)), ...none, roundOff: null, total: null, note: worked.note, reverseCharge: null };
    const lineAmounts: LineAmounts[] = taxable.map((t) => ({ gstRate: null, gstRateSource: null, taxable: t, ...none, lineTotal: null, reverseCharge: null }));
    return { amounts, lineAmounts };
  }
  const t = worked.totals;
  const amounts: BillOut['amounts'] = { placeOfSupply: worked.placeOfSupply, taxable: t.taxable, cgst: t.cgst, sgst: t.sgst, igst: t.igst, roundOff: t.roundOff,
    total: t.total, note: null, reverseCharge: null };
  const lineAmounts: LineAmounts[] = worked.lines.map((l) => ({ gstRate: l.gstRate, gstRateSource: l.gstRateSource, taxable: l.taxable, cgst: l.cgst, sgst: l.sgst,
    igst: l.igst, lineTotal: l.lineTotal, reverseCharge: l.reverseCharge }));
  return { amounts, lineAmounts };
}

/** What the bill owes under reverse charge (ADR-010 §4), its charges' summed, for the bill page (the coordinator, 27 Nov). */
function withReverseCharge(amounts: BillOut['amounts'], lines: readonly LineAmounts[]): BillOut['amounts'] {
  const owed = lines.flatMap((a) => (a.reverseCharge === null ? [] : [a.reverseCharge]));
  if (owed.length === 0) return amounts;
  const sum = (head: 'cgst' | 'sgst' | 'igst') => roundMoney(owed.reduce((s, r) => s.plus(dec(r[head])), dec('0')));
  return { ...amounts, reverseCharge: { cgst: sum('cgst'), sgst: sum('sgst'), igst: sum('igst') } };
}

/** POST /purchasing/bills/preview (bills:write): the unsaved form's lines, worked out as a saved draft's would be. */
export async function previewBill(ctx: Ctx, input: In<typeof previewPurchaseBill>): Promise<Out<typeof previewPurchaseBill>> {
  needCost(ctx, 'work out a supplier bill');
  const supplier = await buyingFrom(ctx, input.supplierId);
  const po = await poLinesOf(ctx, input.lines.flatMap((l) => (l.kind === 'goods' ? [l.poLineId] : [])));
  const rows = input.lines.map((l, n) => {
    const at = { kind: l.kind, itemId: null, qty: null, rate: null, hsn: null, amount: null };
    if (l.kind === 'charge') return { ...at, hsn: l.hsn, amount: l.amount };
    if (l.kind === 'job_work') return { ...at, qty: l.qty, rate: l.rate, hsn: l.hsn };
    const line = po.get(l.poLineId);
    if (line === undefined) throw new AppError('unknown_po_line', 'There is no such purchase order line', [{ path: ['lines', n, 'poLineId'], code: 'unknown_po_line', message: 'There is no such purchase order line' }]);
    return { ...at, itemId: line.itemId, qty: l.qty, rate: l.rate };
  });
  const { amounts, lineAmounts } = await draftAmounts(ctx, supplier, input.supplierInvoiceDate, rows);
  let mismatch: string | null = null;
  if (input.statedTotal !== undefined && amounts.total !== null) {
    try {
      checkStated({ totals: { total: amounts.total as Money }, lines: lineAmounts }, input.statedTotal);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      mismatch = e.message;
    }
  }
  return { amounts: withReverseCharge(amounts, lineAmounts), lines: lineAmounts, mismatch, beforeTds: await mayHoldTds(ctx, input) };
}

/** Whether a service line would get a TDS section by default (ADR-009 §4): the supplier's, else its category's. */
async function mayHoldTds(ctx: Ctx, { supplierId, lines }: In<typeof previewPurchaseBill>): Promise<boolean> {
  if (lines.every((l) => l.kind === 'goods')) return false;
  if (await defaultTdsSection(ctx, supplierId) !== null) return true;
  const named = lines.flatMap((l) => (l.kind === 'charge' && l.expenseCategoryId != null && l.expenseAccountId != null
    ? [{ categoryId: l.expenseCategoryId, accountId: l.expenseAccountId }] : []));
  return [...(await categoryPairs(ctx, named)).values()].some((p) => p.defaultTds !== null);
}

/** Each numbered record once. */
const refs = (rows: readonly (readonly [string, string | null])[]) =>
  [...new Map(rows)].flatMap(([id, number]) => (number === null ? [] : [{ id, number }]));

/** GET /purchasing/bills/:id (purchasing:read): with its lines, how each goods line stands against its PO rate, and its
 * amounts, worked out now while a draft, as stored once posted. */
export async function getBillById(ctx: Ctx, { id }: In<typeof getPurchaseBill>): Promise<BillOut> {
  const b = await billOf(ctx, id, 'purchasing:read');
  const lines = await linesOf(ctx, id);
  const supplier = await getPartyById(ctx, { id: b.partyId });
  const po = await poLinesOf(ctx, lines.flatMap((l) => (l.poLineId === null ? [] : [l.poLineId])));
  const received = await receiptLinesFor(ctx, lines.flatMap((l) => (l.receiptLineId === null ? [] : [l.receiptLineId])), { forUpdate: false });
  const paid = ctx.can('payments:read') ? await receiptsApplied(ctx, 'purchase_bills', [id]) : [];
  const labels = await itemLabels(ctx, lines.flatMap((l) => (l.itemId === null ? [] : [l.itemId])));
  const made = new Map((await jobWorkLinesFor(ctx, lines.flatMap((l) => (l.jobWorkReceiptLineId === null ? [] : [l.jobWorkReceiptLineId])),
    { lock: false })).map((r) => [r.id, r]));
  const tolerance = dec(ctx.settings.get(BILL_TOLERANCE));
  const none = { cgst: null, sgst: null, igst: null };
  let amounts: BillOut['amounts'];
  let lineAmounts: LineAmounts[];
  if (b.status === 'draft') {
    ({ amounts, lineAmounts } = await draftAmounts(ctx, supplier, b.supplierInvoiceDate, lines));
  } else {
    amounts = { placeOfSupply: b.placeOfSupply, taxable: b.taxable ?? '0.00', cgst: b.cgst, sgst: b.sgst, igst: b.igst, roundOff: b.roundOff,
      total: b.total, note: null, reverseCharge: null };
    lineAmounts = lines.map((l) => ({ gstRate: l.gstRate, gstRateSource: l.gstRateSource, taxable: l.taxable ?? '0.00', cgst: l.cgst, sgst: l.sgst,
      igst: l.igst, lineTotal: l.lineTotal,
      reverseCharge: l.rcmCgst === null ? null : { cgst: l.rcmCgst, sgst: l.rcmSgst ?? '0.00', igst: l.rcmIgst ?? '0.00' } }));
  }
  amounts = withReverseCharge(amounts, lineAmounts);
  // The charges as a share of the goods' taxable value: past the tolerance, the bill needs approval (ADR-008 §7).
  const chargesOverTolerance = chargesPast(lines, (i) => lineAmounts[i]?.taxable ?? '0', tolerance);
  const empty = { gstRate: null, gstRateSource: null, taxable: '0.00', ...none, lineTotal: null, reverseCharge: null };
  const [settled] = await purchasingTx(ctx).select({ is: paymentStatusWhere(purchaseBills.owed) }).from(purchaseBills)
    .leftJoin(vDocumentPaid, and(eq(vDocumentPaid.documentTable, 'purchase_bills'), eq(vDocumentPaid.documentId, purchaseBills.id)))
    .where(and(eq(purchaseBills.id, id), listScope(ctx, 'purchasing:read', purchaseBills.createdBy)));
  return {
    paymentStatus: paymentStatusOf(b.status, settled?.is ?? {} as never),
    id: b.id, number: b.number, supplierId: b.partyId, supplierName: supplier.name, businessDate: b.businessDate, status: b.status as Status,
    supplierInvoiceNumber: b.supplierInvoiceNumber, supplierInvoiceDate: b.supplierInvoiceDate, total: b.total as Money | null,
    awaitingApproval: (await awaitingApproval(ctx, billApproval, [id])).has(id),
    open: openOf(b.status, b.owed, (await paidOf(ctx, 'purchase_bills', [id])).get(id)?.paid ?? null), supplierGstin: b.supplierGstin, statedTotal: b.statedTotal as Money, fileId: b.fileId, notes: b.notes, amounts,
    orders: refs([...po.values()].map((l) => [l.orderId, l.orderNumber])), receipts: refs(received.map((r) => [r.receiptId, r.receiptNumber])),
    payments: refs(paid.map((p) => [p.paymentId, p.number])),
    chargesOverTolerance, cancelReason: b.cancelReason, tds: b.tds as Money, texts: await billTexts(ctx, id),
    lines: lines.map((l, i) => {
      const a = lineAmounts[i] ?? empty;
      if (l.kind === 'charge') {
        return { kind: 'charge' as const, id: l.id, lineNo: l.lineNo, charge: l.charge as 'freight', description: l.description ?? '', hsn: l.hsn ?? '',
          amount: l.amount as Money, expenseCategoryId: l.expenseCategoryId, expenseAccountId: l.expenseAccountId, amounts: a };
      }
      const item = labels.get(l.itemId ?? '');
      if (l.kind === 'job_work') {
        // Unseen where the reader can't see the receipt (the auditor on #408): null, never a made-up 0.
        const r = made.get(l.jobWorkReceiptLineId ?? '');
        const over = r === undefined ? null : overPoRate(l.rate ?? '0', r.chargeRate ?? '0');
        return { kind: 'job_work' as const, id: l.id, lineNo: l.lineNo, jobWorkReceiptLineId: l.jobWorkReceiptLineId ?? '', itemId: l.itemId ?? '',
          ...labelOf(item), qty: l.qty ?? '0', rate: l.rate ?? '0', hsn: l.hsn ?? '', chargeRate: r?.chargeRate ?? null,
          receiptNumber: r?.receiptNumber ?? null, overChargeRate: over === null && r !== undefined ? FREE_ITEM : over, overTolerance: r === undefined ? null : pastTolerance(over, tolerance), amounts: a };
      }
      const p = po.get(l.poLineId ?? '');
      const over = overPoRate(l.rate ?? '0', p?.rate ?? '0');
      return { kind: 'goods' as const, id: l.id, lineNo: l.lineNo, poLineId: l.poLineId ?? '', receiptLineId: l.receiptLineId, itemId: l.itemId ?? '',
        ...labelOf(item), qty: l.qty ?? '0', rate: l.rate ?? '0', poRate: p?.rate ?? '0', poNumber: p?.orderNumber ?? '', overPoRate: over ?? FREE_ITEM,
        overTolerance: pastTolerance(over, tolerance), amounts: a };
    }),
  };
}
