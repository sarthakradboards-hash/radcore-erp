// Invoices (M3-09, RAD-113; ADR-007 §1–§4, §7; ADR-006 §6, F6): a party's posted deliveries billed, all or part of
// their lines. A draft is changed and thrown away freely; posting is invoice-post.ts's. A line bills no more of a
// delivery line than is still out (not taken back, not already invoiced), at its order line's rate and discount unless
// the person sets another.
import { after, creditNotes, deliveries, deliveryLines, invoiceAmendments, invoiceEmails, invoiceLines, invoices, invoiceTexts, salesOrderLines, salesOrders, salesTx } from '@radcore/db/sales';
import { vDocumentPaid } from '@radcore/db/views';
import { companyForInvoice, listFilterOf, paymentStatusOf, paymentStatusWhere, receiptsApplied } from '@radcore/lib-accounts';
import { asQuantity, dec, roundMoney, sum, type In, type Money, type Out } from '@radcore/lib-common';
import {
  AppError, type Ctx, cursorOf, DATED_PAGE_KEY, insertOne, listScope, principalId, principalsOf, rowOf, today, wrongStatus,
  resolvedTexts,
} from '@radcore/lib-platform';
import { chassisNumbers, checkQuantity, itemLabels, serialKey, soldCondition, soldUnits } from '@radcore/lib-stock';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { agentFor, agentNamed } from './agents.ts';
import { datedPage, partyName } from './party-names.ts';
import type { createInvoice, getInvoice, listInvoices, updateInvoice } from '../contract.ts';
import { billableSerials, picksOf, returnedOf, type Returned } from './delivered.ts';
import { correctionNotes, swapped } from './swapped.ts';
import { amountsForRead } from './document-amounts.ts';
import { checkDate } from './document-rules.ts';
import { approvedBy } from './order-checks.ts';
import { invoiceOwner } from './invoice-rules.ts';
import { listRatesOf, priceListOf } from './party-price-lists.ts';
import { atPath, numberedBatches, sellingTo } from './document-lines.ts';

export type LineIn = In<typeof createInvoice>['lines'][number];
type Status = 'draft' | 'posted' | 'cancelled';

const header = { id: invoices.id, number: invoices.number, partyId: invoices.partyId, businessDate: invoices.businessDate, dueDate: invoices.dueDate,
  status: invoices.status, notes: invoices.notes, total: invoices.total };

/** The invoice, locked when it's to be written, within the principal's scope for `permission` (else not_found), by its
 * owner (ADR-007 §7). */
export async function invoiceOf(ctx: Ctx, id: string, permission: string, forUpdate = false) {
  const row = await rowOf(salesTx(ctx).select().from(invoices).where(eq(invoices.id, id)), forUpdate, 'There is no such invoice');
  ctx.see(permission, { owner: row.owner });
  return row;
}

/** An invoice's last amendment, by its number: the GSTIN it gave and that number; undefined if it has none. */
export async function lastAmendmentOf(ctx: Ctx, invoiceId: string): Promise<{ gstin: string; no: number } | undefined> {
  const [last] = await salesTx(ctx).select({ gstin: invoiceAmendments.newGstin, no: invoiceAmendments.amendmentNo }).from(invoiceAmendments)
    .where(eq(invoiceAmendments.invoiceId, invoiceId)).orderBy(desc(invoiceAmendments.amendmentNo)).limit(1);
  return last;
}

/** The GSTIN an invoice's last amendment gave it, or null if it has none. */
export const amendedGstinOf = async (ctx: Ctx, invoiceId: string): Promise<string | null> => (await lastAmendmentOf(ctx, invoiceId))?.gstin ?? null;

/** Whose an invoice is: its deliveries' shared owner, else the principal making it (invoice-rules.ts). */
export const ownerOf = (ctx: Ctx, lines: readonly CheckedLine[]): string =>
  invoiceOwner(lines.map((l) => l.delivery.owner), principalId(ctx.principal));
/** A billed line as checked: what it bills, at what price, and the delivery line it bills with what's gone from it. */
export type CheckedLine = {
  lineNo: number; deliveryLineId: string; itemId: string; qty: string; rate: string; discountPercent: string; priceChanged: boolean;
  /** Its order line's own rate and discount. */
  ordered: { rate: string; discountPercent: string };
  /** What its discount is measured from (the architect on RAD-113): its order line's list rate when its price is
   * unchanged, else the invoice's list's rate on the invoice's date; null when the list has none. */
  listRate: string | null; listVersionId: string | null; listTaxInclusive: boolean;
  delivery: { id: string; businessDate: string; locationId: string; owner: string };
  sent: { qty: string; value: string | null; taxable: string | null; gst: string | null }; gone: Returned;
};

/**
 * An invoice's lines against the party's posted deliveries: each names a line of a posted delivery to this party, within
 * the principal's scope for `permission` (`not_on_source`, `other_party`), once, in a quantity its item's unit allows
 * and no more than is still out (`over_quantity`), at the order line's rate and discount unless set. One invoice may
 * bill deliveries of several orders and owners. Locks the deliveries, by id, when posting, so two invoices of one
 * delivery take turns over what's left of it.
 */
export async function checkedLines(ctx: Ctx, partyId: string, lines: readonly LineIn[],
  o: { priceListId: string | null; on: string; forUpdate?: boolean; permission?: string }): Promise<CheckedLine[]> {
  const forUpdate = o.forUpdate === true;
  const permission = o.permission ?? 'invoices:write';
  const tx = salesTx(ctx);
  const ids = [...new Set(lines.map((l) => l.deliveryLineId))];
  const sent = new Map((await swapped(ctx, await tx.select({ id: deliveryLines.id, deliveryId: deliveryLines.deliveryId, itemId: deliveryLines.itemId,
    qty: deliveryLines.qty, picks: deliveryLines.picks, value: deliveryLines.value, taxable: deliveryLines.taxable, gst: deliveryLines.gst,
    rate: salesOrderLines.rate, discountPercent: salesOrderLines.discountPercent, listRate: salesOrderLines.listRate,
    listVersionId: salesOrderLines.listVersionId }).from(deliveryLines)
    .innerJoin(salesOrderLines, eq(salesOrderLines.id, deliveryLines.orderLineId))
    .where(inArray(deliveryLines.id, ids)))).map((l) => [l.id, l])); // a contract's lines are one or more
  const deliveryIds = [...new Set([...sent.values()].map((l) => l.deliveryId))].toSorted();
  const sel = tx.select({ id: deliveries.id, partyId: deliveries.partyId, status: deliveries.status, owner: deliveries.owner,
    businessDate: deliveries.businessDate, locationId: deliveries.locationId }).from(deliveries)
    .where(inArray(deliveries.id, deliveryIds)).orderBy(asc(deliveries.id));
  const found = new Map(deliveryIds.length === 0 ? [] : (forUpdate ? await sel.for('update') : await sel).map((d) => [d.id, d]));
  const gone = await returnedOf(ctx, [...sent.values()]);
  const seen = new Set<string>();
  const rows: CheckedLine[] = [];
  for (const [n, l] of lines.entries()) {
    const line = sent.get(l.deliveryLineId);
    const delivery = line === undefined ? undefined : found.get(line.deliveryId);
    const path = ['lines', n, 'deliveryLineId'];
    if (line === undefined || delivery === undefined || delivery.status !== 'posted' || seen.has(line.id)
      || !ctx.can(permission, { owner: delivery.owner })) {
      throw new AppError('not_on_source', 'A line isn’t on a posted delivery you can bill',
        [{ path, code: 'not_on_source', message: line !== undefined && seen.has(line.id) ? 'Name each delivery line once' : 'Choose a posted delivery’s line' }]);
    }
    if (delivery.partyId !== partyId) {
      throw new AppError('other_party', 'An invoice bills one party’s deliveries', [{ path, code: 'other_party', message: 'This delivery is another party’s' }]);
    }
    seen.add(line.id);
    await checkQuantity(ctx, line.itemId, l.qty).catch(atPath(['lines', n, 'qty']));
    const was = gone.get(line.id);
    if (was === undefined) throw new Error(`delivery line ${line.id} has no answer`);
    const out = dec(line.qty).minus(dec(was.qty));
    if (dec(l.qty).gt(out)) {
      throw new AppError('over_quantity', 'That’s more than is still to invoice on this delivery',
        [{ path: ['lines', n, 'qty'], code: 'over_quantity', message: `${asQuantity(out)} still to invoice` }]);
    }
    const rate = l.rate ?? line.rate;
    const discountPercent = l.discountPercent ?? line.discountPercent;
    rows.push({ lineNo: n + 1, deliveryLineId: line.id, itemId: line.itemId, qty: l.qty, rate, discountPercent,
      priceChanged: !dec(rate).eq(dec(line.rate)) || !dec(discountPercent).eq(dec(line.discountPercent)),
      ordered: { rate: line.rate, discountPercent: line.discountPercent },
      listRate: line.listRate, listVersionId: line.listVersionId, listTaxInclusive: false,
      delivery: { id: delivery.id, businessDate: delivery.businessDate, locationId: delivery.locationId, owner: delivery.owner },
      sent: { qty: line.qty, value: line.value, taxable: line.taxable, gst: line.gst }, gone: was });
  }
  // A changed line is measured from the invoice's own list on its date, never from its order's or a typed rate.
  const changed = rows.filter((r) => r.priceChanged);
  const listed = await listRatesOf(ctx, o.priceListId, o.on, changed.map((r) => r.itemId));
  changed.forEach((r, i) => Object.assign(r, listed[i]));
  return rows;
}


/** The posted credit notes against these invoices, and what each invoice has been credited by them. A note's owner is its invoice's. */
async function noteCreditsOf(ctx: Ctx, invoiceIds: readonly string[]) {
  const notes = invoiceIds.length === 0 ? [] : await salesTx(ctx).select({ id: creditNotes.id, number: creditNotes.number, invoiceId: creditNotes.invoiceId,
    total: creditNotes.total, taxable: creditNotes.taxable, of: invoices.taxable }).from(creditNotes)
    .innerJoin(invoices, eq(invoices.id, creditNotes.invoiceId)).where(and(inArray(creditNotes.invoiceId, [...invoiceIds]), eq(creditNotes.status, 'posted'),
    listScope(ctx, 'sales:read', creditNotes.owner))).orderBy(asc(creditNotes.number));
  return (id: string) => {
    const own = notes.filter((n) => n.invoiceId === id);
    return { credited: roundMoney(sum(own.map((n) => n.total ?? '0'))),
      fullyCredited: own.length > 0 && sum(own.map((n) => n.taxable ?? '0')).gte(dec(own[0]?.of ?? '0')), creditNotes: own.map((n) => ({ id: n.id, number: n.number ?? '' })) };
  };
}

/** GET /sales/invoices (sales:read): newest first, a page at a time, the principal's own when that's their scope. */
export async function listInvoicesPage(ctx: Ctx, input: In<typeof listInvoices>): Promise<Out<typeof listInvoices>> {
  const key = cursorOf(DATED_PAGE_KEY, input.after);
  const is = paymentStatusWhere(invoices.total);
  const rows = await salesTx(ctx).select({ ...header, createdAt: invoices.createdAt, is }).from(invoices)
    .leftJoin(vDocumentPaid, and(eq(vDocumentPaid.documentTable, 'invoices'), eq(vDocumentPaid.documentId, invoices.id))).where(and(
    input.filter.paymentStatus === undefined ? undefined : and(eq(invoices.status, 'posted'), is[input.filter.paymentStatus]),
    input.filter.status === undefined ? undefined : eq(invoices.status, input.filter.status),
    input.filter.partyId === undefined ? undefined : eq(invoices.partyId, input.filter.partyId),
    input.filter.orderId === undefined ? undefined : inArray(invoices.id, salesTx(ctx).select({ id: invoiceLines.invoiceId }).from(invoiceLines)
      .innerJoin(deliveryLines, eq(deliveryLines.id, invoiceLines.deliveryLineId))
      .innerJoin(deliveries, eq(deliveries.id, deliveryLines.deliveryId)).where(eq(deliveries.orderId, input.filter.orderId))),
    input.filter.deliveryId === undefined ? undefined : inArray(invoices.id, salesTx(ctx).select({ id: invoiceLines.invoiceId }).from(invoiceLines)
      .innerJoin(deliveryLines, eq(deliveryLines.id, invoiceLines.deliveryLineId)).where(eq(deliveryLines.deliveryId, input.filter.deliveryId))),
    listScope(ctx, 'sales:read', invoices.owner),
    await listFilterOf(ctx, { number: invoices.number, partyId: invoices.partyId, date: invoices.businessDate }, input.filter),
    after([invoices.businessDate, invoices.createdAt, invoices.id], key && [key.date, key.at, key.id], 'desc'),
  )).orderBy(desc(invoices.businessDate), desc(invoices.createdAt), desc(invoices.id)).limit(input.limit + 1);
  const { items, next } = await datedPage(ctx, rows, input.limit);
  const credits = await noteCreditsOf(ctx, items.map((r) => r.id));
  return { items: items.map(({ is: states, ...r }) => ({ ...r, status: r.status as Status, paymentStatus: paymentStatusOf(r.status, states), credited: credits(r.id).credited, fullyCredited: credits(r.id).fullyCredited })), next };
}

/** Each delivery line's batches as its goods left, with their numbers, and its units still out (ui-2 on #298). */
async function goodsOf(ctx: Ctx, deliveryLineIds: readonly string[]) {
  const rows = deliveryLineIds.length === 0 ? [] : await swapped(ctx, await salesTx(ctx).select({ id: deliveryLines.id,
    picks: deliveryLines.picks }).from(deliveryLines).where(inArray(deliveryLines.id, [...deliveryLineIds])));
  const picked = await numberedBatches(ctx, rows.map((r) => ({ id: r.id, batches: picksOf(r.picks).batches })));
  const out = await soldUnits(ctx, deliveryLineIds);
  return new Map(picked.map((p) => [p.id, { batches: p.batches, units: out.get(p.id) ?? [] }]));
}

/** Each invoice line's units as its printout names them, by line number (D-015): serials of the delivery line it bills
 * (never goods.units, which drops one that came back), with the chassis number where the unit has one.
 * shortcut: a line billing only part of what was left prints none, as which units it bills isn't stored; store them on
 * the invoice line (a migration) if part-billing units is used. */
export async function billedUnits(ctx: Ctx, invoiceId: string, cancelledAt: Date | null): Promise<Map<number, string>> {
  const lines = await salesTx(ctx).select({ lineNo: invoiceLines.lineNo, deliveryLineId: invoiceLines.deliveryLineId, itemId: invoiceLines.itemId,
    qty: invoiceLines.qty }).from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId));
  const left = await billableSerials(ctx, lines.map((l) => l.deliveryLineId), cancelledAt);
  const billed = lines.map((l) => {
    const serials = left.get(l.deliveryLineId) ?? [];
    return { ...l, serials: dec(l.qty).eq(serials.length) ? serials : [] };
  });
  const chassis = await chassisNumbers(ctx, billed.flatMap((l) => l.serials.map((serialNo) => ({ itemId: l.itemId, serialNo }))));
  const corrected = await correctionNotes(ctx, lines.map((l) => l.deliveryLineId));
  return new Map(billed.flatMap((l) => (l.serials.length === 0 ? [] : [[l.lineNo, l.serials.map((s) => {
    const no = chassis.get(`${l.itemId}:${serialKey(s)}`);
    const note = corrected.get(`${l.deliveryLineId}:${serialKey(s)}`);
    return `Serial ${s}${no === undefined ? '' : `, chassis ${no}`}${note === undefined ? '' : `. ${note}`}`;
  }).join('\n')] as const])));
}

/** An invoice's ship-to, and its issuer and buyer as frozen onto it when it posted. */
export const issuedParts = (r: typeof invoices.$inferSelect) => ({
  shipTo: r.shipToName === null ? null : { name: r.shipToName, address: r.shipToAddress ?? '', stateCode: r.shipToStateCode ?? '' },
  issuer: { legalName: r.issuerLegalName ?? '', gstin: r.issuerGstin ?? '', addressLine1: r.issuerAddressLine1 ?? '',
    addressLine2: r.issuerAddressLine2, city: r.issuerCity ?? '', pincode: r.issuerPincode ?? '', stateCode: r.issuerStateCode ?? '' },
  buyer: { name: r.buyerName ?? '', gstin: r.buyerGstin, addressLine1: r.buyerAddressLine1, addressLine2: r.buyerAddressLine2,
    city: r.buyerCity, pincode: r.buyerPincode, stateCode: r.buyerStateCode ?? '' },
});

/** An invoice's sections and notes, in their places (RAD-228). */
export async function invoiceTextsOf(ctx: Ctx, invoiceId: string): Promise<{ afterLine: number; kind: 'section' | 'note'; text: string }[]> {
  const rows = await salesTx(ctx).select({ afterLine: invoiceTexts.afterLine, kind: invoiceTexts.kind, text: invoiceTexts.text })
    .from(invoiceTexts).where(eq(invoiceTexts.invoiceId, invoiceId)).orderBy(asc(invoiceTexts.afterLine), asc(invoiceTexts.seq));
  return rows.map((r) => ({ ...r, kind: r.kind === 'section' ? 'section' : 'note' }));
}

/** The deliveries an invoice bills, with their orders; only those the principal may see. A posted delivery and a confirmed
 * order have numbers. */
async function billedOf(ctx: Ctx, invoiceId: string): Promise<{ id: string; number: string; orderId: string; orderNumber: string }[]> {
  const rows = await salesTx(ctx).select({ id: deliveries.id, number: deliveries.number, orderId: salesOrders.id, orderNumber: salesOrders.number })
    .from(invoiceLines).innerJoin(deliveryLines, eq(deliveryLines.id, invoiceLines.deliveryLineId))
    .innerJoin(deliveries, eq(deliveries.id, deliveryLines.deliveryId)).innerJoin(salesOrders, eq(salesOrders.id, deliveries.orderId))
    .where(and(eq(invoiceLines.invoiceId, invoiceId), listScope(ctx, 'sales:read', deliveries.owner), listScope(ctx, 'sales:read', salesOrders.createdBy)))
    .orderBy(asc(deliveries.number));
  // One row a billed line: one entry a delivery.
  return [...new Map(rows.map((r) => [r.id, { ...r, number: r.number ?? '', orderNumber: r.orderNumber ?? '' }])).values()];
}

/** GET /sales/invoices/:id (sales:read): with its frozen issuer and buyer, once posted. */
export async function getInvoiceById(ctx: Ctx, { id }: In<typeof getInvoice>): Promise<Out<typeof getInvoice>> {
  const r = await invoiceOf(ctx, id, 'sales:read');
  const lines = await salesTx(ctx).select({ id: invoiceLines.id, lineNo: invoiceLines.lineNo, deliveryLineId: invoiceLines.deliveryLineId,
    itemId: invoiceLines.itemId, qty: invoiceLines.qty, rate: invoiceLines.rate, discountPercent: invoiceLines.discountPercent,
    hsn: invoiceLines.hsn, gstRate: invoiceLines.gstRate, gstRateSource: invoiceLines.gstRateSource, taxable: invoiceLines.taxable,
    cgst: invoiceLines.cgst, sgst: invoiceLines.sgst, igst: invoiceLines.igst, cessAdValorem: invoiceLines.cessAdValorem,
    cessPerUnitAmount: invoiceLines.cessPerUnitAmount, lineTotal: invoiceLines.lineTotal, cost: invoiceLines.cost,
    deliveryTaxable: invoiceLines.deliveryTaxable, deliveryGst: invoiceLines.deliveryGst, unitCondition: invoiceLines.unitCondition, itemName: invoiceLines.itemName })
    .from(invoiceLines).where(eq(invoiceLines.invoiceId, id)).orderBy(asc(invoiceLines.lineNo));
  const frozen = r.status !== 'draft';
  // A draft's units' condition is read as it stands; a posted line's is the one it carries (the architect on RAD-112).
  const live = frozen ? new Map<string, string | null>() : await soldCondition(ctx, lines.map((l) => l.deliveryLineId));
  const goods = await goodsOf(ctx, lines.map((l) => l.deliveryLineId));
  const units = await billedUnits(ctx, id, r.cancelledAt);
  const [settled] = await salesTx(ctx).select({ is: paymentStatusWhere(invoices.total) }).from(invoices)
    .leftJoin(vDocumentPaid, and(eq(vDocumentPaid.documentTable, 'invoices'), eq(vDocumentPaid.documentId, invoices.id)))
    .where(and(eq(invoices.id, id), listScope(ctx, 'sales:read', invoices.owner)));
  const labels = await itemLabels(ctx, lines.map((l) => l.itemId));
  // A draft's line carries no HSN yet, so it's the item's, which posting will store (RAD-277).
  const shown = lines.map(({ itemName, ...l }) => ({ ...l, sku: labels.get(l.itemId)?.sku ?? '', name: itemName ?? labels.get(l.itemId)?.name ?? '', hsn: l.hsn ?? labels.get(l.itemId)?.hsn ?? null,
    unitCondition: (frozen ? l.unitCondition : live.get(l.deliveryLineId) ?? null) as 'demo' | 'used' | 'damaged' | null,
    serialText: units.get(l.lineNo) ?? null, goods: goods.get(l.deliveryLineId) ?? { batches: [], units: [] } }));
  const [mail] = await salesTx(ctx).select({ at: invoiceEmails.emailedAt, by: invoiceEmails.emailedBy }).from(invoiceEmails).where(eq(invoiceEmails.invoiceId, id));
  const who = await principalsOf(ctx, mail?.by == null ? [] : [mail.by]);
  // A draft's figures are worked out now, as posting will work them out, and nothing is stored (RAD-277).
  const drafted = frozen ? null : await amountsForRead(ctx, r, shown);
  const a = drafted?.amounts;
  return {
    emailedAt: mail?.at?.toISOString() ?? null, emailedBy: mail?.by == null ? null : who(mail.by),
    id: r.id, number: r.number, partyId: r.partyId, partyName: await partyName(ctx, r.partyId), businessDate: r.businessDate,
    status: r.status as Status, notes: r.notes, total: r.total as Money, ...issuedParts(r), agent: await agentNamed(ctx, r.agentId),
    paymentStatus: paymentStatusOf(r.status, settled?.is ?? {} as never), deliveries: await billedOf(ctx, id), ...(await noteCreditsOf(ctx, [id]))(id),
    receipts: ctx.can('payments:read') ? [...new Map((await receiptsApplied(ctx, 'invoices', [id])).map((p) => [p.paymentId, { id: p.paymentId, number: p.number }])).values()] : [],
    approvedBy: await approvedBy(ctx, r.overrideVersion, (await salesTx(ctx).select({ id: deliveries.orderId }).from(deliveryLines)
      .innerJoin(deliveries, eq(deliveries.id, deliveryLines.deliveryId)).where(inArray(deliveryLines.id, lines.map((l) => l.deliveryLineId)))).map((o) => o.id)),
    // A draft has no issuer or buyer yet: they're frozen onto it as it posts.
    ...(frozen ? {} : { issuer: null, buyer: null }),
    amendedGstin: frozen ? await amendedGstinOf(ctx, r.id) : null,
    note: a?.note ?? null, dueDate: r.dueDate,
    eInvoice: r.irn === null ? null : { irn: r.irn, ackNumber: r.irnAckNumber ?? '', ackDate: r.irnAckDate ?? '', qr: r.irnQr ?? '',
      cancelledAt: r.irnCancelledAt?.toISOString() ?? null },
    placeOfSupply: a === undefined ? r.placeOfSupply : a.placeOfSupply, taxable: (a?.taxable ?? r.taxable) as Money,
    cgst: (a?.cgst ?? r.cgst) as Money, sgst: (a?.sgst ?? r.sgst) as Money, igst: (a?.igst ?? r.igst) as Money, cess: r.cess as Money,
    roundOff: a?.roundOff ?? r.roundOff, ...(a?.total == null ? {} : { total: a.total as Money }),
    lines: drafted === null ? shown : shown.map((l, i) => ({ ...l, ...drafted.lines[i]?.amounts })), texts: await invoiceTextsOf(ctx, id),
  };
}

/** What only the quick bill adds to an invoice (never a route: the contract has none): its own due date (RAD-255). */
export type InvoiceIn = In<typeof createInvoice> & { dueDate?: string | null };

/** Where goods handed over at the counter go: the shop, so their tax is the counter's (the architect on RAD-115; CA-08's default). */
async function shopShipTo(ctx: Ctx) {
  const shop = await companyForInvoice(ctx);
  return { name: shop.legalName, stateCode: shop.stateCode,
    address: [shop.addressLine1, shop.addressLine2, shop.city, shop.pincode].filter((x) => x !== null && x !== '').join(', ') };
}

/** The ship-to of the orders these delivery lines deliver (RAD-254): one address an invoice. An online order's may lack a name.
 * An order handed over at the shop is shipped there, however it's billed (RAD-255). */
export async function ordersShipTo(ctx: Ctx, partyId: string, deliveryLineIds: readonly string[]) {
  const found = await salesTx(ctx).select({ owner: deliveries.owner, name: salesOrders.shipToName, address: salesOrders.shipToAddress,
    stateCode: salesOrders.shipToStateCode, handedOver: salesOrders.handedOver }).from(deliveryLines).innerJoin(deliveries, eq(deliveries.id, deliveryLines.deliveryId))
    .innerJoin(salesOrders, eq(salesOrders.id, deliveries.orderId)).where(inArray(deliveryLines.id, [...deliveryLineIds]));
  // Whoever bills these deliveries holds invoices:write over them (checkedLines), whether or not they see the sale.
  for (const r of found) ctx.see('invoices:write', { owner: r.owner });
  const shop = found.some((r) => r.handedOver) ? await shopShipTo(ctx) : null;
  const going = found.map((r) => (r.handedOver && shop !== null ? { ...r, ...shop } : r));
  const rows = [...new Map(going.map((r) => [JSON.stringify([r.address, r.stateCode]), r])).values()];
  if (rows.length > 1) throw new AppError('ship_to_differs', 'These deliveries go to different addresses, so one invoice can’t charge GST for both: make a separate invoice for each address, deleting this draft if it’s already one');
  const [to] = rows;
  return to?.stateCode == null ? null : { name: to.name ?? await partyName(ctx, partyId), address: to.address ?? '', stateCode: to.stateCode };
}

/** The one agent of the orders these delivery lines deliver, or null where they differ or name none. */
async function ordersAgent(ctx: Ctx, deliveryLineIds: readonly string[]): Promise<string | null> {
  const found = await salesTx(ctx).select({ owner: deliveries.owner, agentId: salesOrders.agentId }).from(deliveryLines)
    .innerJoin(deliveries, eq(deliveries.id, deliveryLines.deliveryId)).innerJoin(salesOrders, eq(salesOrders.id, deliveries.orderId))
    .where(inArray(deliveryLines.id, [...deliveryLineIds]));
  for (const r of found) ctx.see('invoices:write', { owner: r.owner });
  const [first, ...rest] = [...new Set(found.map((f) => f.agentId))];
  return rest.length === 0 ? first ?? null : null;
}

/** A draft written whole: a new one (`id` null), or one rewritten, its lines replaced and any override approved for the
 * old one stale. Answers its id. */
async function drafted(ctx: Ctx, id: string | null, input: InvoiceIn, viaJob = false): Promise<string> {
  checkDate(input.businessDate, today());
  // An invoice bills deliveries already made (D-073).
  await sellingTo(ctx, input.partyId, true);
  const priceListId = await priceListOf(ctx, input.partyId);
  if (!viaJob) await refuseJobDeliveries(ctx, input.lines.map((l) => l.deliveryLineId));
  const lines = await checkedLines(ctx, input.partyId, input.lines, { priceListId, on: input.businessDate });
  const texts = await resolvedTexts(input.texts, () => (id === null ? Promise.resolve([]) : invoiceTextsOf(ctx, id)), lines.length);
  const tx = salesTx(ctx);
  const shipTo = await ordersShipTo(ctx, input.partyId, lines.map((l) => l.deliveryLineId));
  // Left out, a new invoice takes the agent its orders agree on (D-055), and a change keeps its own.
  const agentId = await agentFor(ctx, input.agentId, id === null ? await ordersAgent(ctx, lines.map((l) => l.deliveryLineId))
    : (await invoiceOf(ctx, id, 'invoices:write')).agentId);
  const head = { partyId: input.partyId, businessDate: input.businessDate, notes: input.notes, owner: ownerOf(ctx, lines), priceListId, agentId,
    shipToName: shipTo?.name ?? null, shipToAddress: shipTo?.address ?? null, shipToStateCode: shipTo?.stateCode ?? null,
    ...(input.dueDate === undefined ? {} : { dueDate: input.dueDate }) };
  if (id !== null) {
    await tx.update(invoices).set({ ...head, overrideVersion: null, overrideAfter: null }).where(eq(invoices.id, id));
    await tx.delete(invoiceLines).where(eq(invoiceLines.invoiceId, id));
    await tx.delete(invoiceTexts).where(eq(invoiceTexts.invoiceId, id));
  }
  const invoiceId = id ?? (await insertOne(tx.insert(invoices).values(head).returning({ id: invoices.id }))).id;
  await tx.insert(invoiceLines).values(lines.map((l) => ({ lineNo: l.lineNo, deliveryLineId: l.deliveryLineId, itemId: l.itemId, qty: l.qty,
    rate: l.rate, discountPercent: l.discountPercent, listRate: l.listRate, listVersionId: l.listVersionId, invoiceId })));
  if (texts.length > 0) await tx.insert(invoiceTexts).values(texts.map((t) => ({ ...t, invoiceId })));
  return invoiceId;
}

/** A service job's delivery is invoiced only by its hand-back or Bill again, whole, so a job has one live invoice (ADR-011 §6). */
async function refuseJobDeliveries(ctx: Ctx, deliveryLineIds: readonly string[]): Promise<void> {
  const [job] = await salesTx(ctx).select({ owner: deliveries.owner }).from(deliveryLines)
    .innerJoin(deliveries, eq(deliveries.id, deliveryLines.deliveryId)).innerJoin(salesOrders, eq(salesOrders.id, deliveries.orderId))
    .where(and(inArray(deliveryLines.id, [...deliveryLineIds]), eq(salesOrders.source, 'job'))).limit(1);
  if (job !== undefined) ctx.see('sales:read', { owner: job.owner });
  if (job !== undefined) throw new AppError('use_job', 'A service job’s parts are billed on the job: use its hand-back or Bill again');
}

/** The invoice of a service job's delivery (ADR-011 §6), reached by no route: the quick bill's and Bill again's. */
export async function addJobInvoice(ctx: Ctx, input: InvoiceIn): Promise<Out<typeof createInvoice>> {
  return { id: await drafted(ctx, null, input, true) };
}

/** POST /sales/invoices (invoices:write): a draft of a party's posted deliveries' lines. */
export async function addInvoice(ctx: Ctx, input: InvoiceIn): Promise<Out<typeof createInvoice>> {
  return { id: await drafted(ctx, null, input) };
}

/** PUT /sales/invoices/:id (invoices:write): a draft, rewritten whole. */
export async function changeInvoice(ctx: Ctx, { id, ...input }: In<typeof updateInvoice>): Promise<Out<typeof updateInvoice>> {
  const now = await invoiceOf(ctx, id, 'invoices:write', true);
  if (now.status !== 'draft') throw wrongStatus('invoice', now.status);
  await drafted(ctx, id, input);
  return {};
}
