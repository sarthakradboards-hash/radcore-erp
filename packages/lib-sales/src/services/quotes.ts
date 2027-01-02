// Quotes (M3-08, RAD-112; ADR-007 §1, §3, §4): what we offered a party, at what rates. A quote posts nothing. It's
// edited as a draft, sent (its number drawn, last), then accepted (which makes a draft order from it), declined or
// expired. A draft is thrown away freely: it never had a number.
import { after, salesOrderLines, salesOrders, salesOrderTexts, salesQuoteLines, salesQuotes, salesQuoteTexts, salesTx } from '@radcore/db/sales';
import { listFilterOf, holdPeriod } from '@radcore/lib-accounts';
import type { In, Out, SalesQuoteStatus } from '@radcore/lib-common';
import { backToInterested, endFollowUps, holdLead } from '@radcore/lib-crm';
import { type Ctx, cursorOf, DATED_PAGE_KEY, defineSeries, insertOne, listScope, nextNumber, principalsOf, resolvedTexts, rowOf, today } from '@radcore/lib-platform';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { otherLiveBooking } from './booking-holds.ts';
import { partyShipTo, priced } from './orders.ts';
import { datedPage, partyName } from './party-names.ts';
import type {
  acceptQuote, closeQuote, createQuote, deleteQuote, getQuote, listQuotes, sendQuote, updateQuote,
} from '../contract.ts';
import { amountsForRead, amountsOf, frozenHeader, frozenLine } from './document-amounts.ts';
import { checkDate, mayEdit, mayMove } from './document-rules.ts';
import { checkedLines, labelled, refuseCounterCustomer, sellingTo } from './document-lines.ts';

/** Quotes' numbers (§3): QT/26-27/00001, drawn when a quote is sent. */
export const QUOTE_SERIES = defineSeries('sales.quote', 'QT', { digits: 5, label: 'Quotations' });

const header = { id: salesQuotes.id, number: salesQuotes.number, partyId: salesQuotes.partyId, businessDate: salesQuotes.businessDate,
  validUntil: salesQuotes.validUntil, status: salesQuotes.status, notes: salesQuotes.notes, total: salesQuotes.total };

/** The quote, locked when it's to be written, within the principal's scope for `permission` (else not_found). */
export async function quoteOf(ctx: Ctx, id: string, permission: string, forUpdate = false) {
  const row = await rowOf(salesTx(ctx).select({ ...header, owner: salesQuotes.createdBy, leadId: salesQuotes.leadId, emailedAt: salesQuotes.emailedAt, emailedBy: salesQuotes.emailedBy, stored: { placeOfSupply: salesQuotes.placeOfSupply,
    taxable: salesQuotes.taxable, cgst: salesQuotes.cgst, sgst: salesQuotes.sgst, igst: salesQuotes.igst, roundOff: salesQuotes.roundOff,
    total: salesQuotes.total } }).from(salesQuotes).where(eq(salesQuotes.id, id)), forUpdate, 'There is no such quote');
  const { owner, ...quote } = row;
  ctx.see(permission, { owner });
  return quote;
}

/** GET /sales/quotes (sales:read): newest first, a page at a time, the principal's own when that's their scope. */
export async function listQuotesPage(ctx: Ctx, input: In<typeof listQuotes>): Promise<Out<typeof listQuotes>> {
  const key = cursorOf(DATED_PAGE_KEY, input.after);
  const rows = await salesTx(ctx).select({ ...header, createdAt: salesQuotes.createdAt }).from(salesQuotes).where(and(
    input.filter.status === undefined ? undefined : eq(salesQuotes.status, input.filter.status),
    input.filter.partyId === undefined ? undefined : eq(salesQuotes.partyId, input.filter.partyId),
    input.filter.leadId === undefined ? undefined : eq(salesQuotes.leadId, input.filter.leadId),
    listScope(ctx, 'sales:read', salesQuotes.createdBy),
    await listFilterOf(ctx, { number: salesQuotes.number, partyId: salesQuotes.partyId, date: salesQuotes.businessDate }, input.filter),
    after([salesQuotes.businessDate, salesQuotes.createdAt, salesQuotes.id], key && [key.date, key.at, key.id], 'desc'),
  )).orderBy(desc(salesQuotes.businessDate), desc(salesQuotes.createdAt), desc(salesQuotes.id)).limit(input.limit + 1);
  const { items, next } = await datedPage(ctx, rows, input.limit);
  // Which of these made an order that is still a draft, in the list's scope.
  const accepted = items.filter((r) => r.status === 'accepted').map((r) => r.id);
  const waiting = new Set(accepted.length === 0 ? [] : (await salesTx(ctx).select({ quoteId: salesOrders.quoteId }).from(salesOrders).where(and(
    inArray(salesOrders.quoteId, accepted), eq(salesOrders.status, 'draft'), listScope(ctx, 'sales:read', salesOrders.createdBy)))).map((o) => o.quoteId));
  return { items: items.map((r) => ({ ...r, status: r.status as SalesQuoteStatus, orderWaiting: waiting.has(r.id) })), next };
}

/** A quote's sections and notes, in their places (RAD-228). */
async function quoteTexts(ctx: Ctx, quoteId: string): Promise<{ afterLine: number; kind: 'section' | 'note'; text: string }[]> {
  const rows = await salesTx(ctx).select({ afterLine: salesQuoteTexts.afterLine, kind: salesQuoteTexts.kind, text: salesQuoteTexts.text })
    .from(salesQuoteTexts).where(eq(salesQuoteTexts.quoteId, quoteId)).orderBy(asc(salesQuoteTexts.afterLine), asc(salesQuoteTexts.seq));
  return rows.map((r) => ({ ...r, kind: r.kind === 'section' ? 'section' : 'note' }));
}

/** GET /sales/quotes/:id (sales:read). The order it became, read through the order, in the list's scope (E7). */
export async function getQuoteById(ctx: Ctx, { id }: In<typeof getQuote>): Promise<Out<typeof getQuote>> {
  const row = await quoteOf(ctx, id, 'sales:read');
  const [order] = await salesTx(ctx).select({ id: salesOrders.id }).from(salesOrders)
    .where(and(eq(salesOrders.quoteId, id), listScope(ctx, 'sales:read', salesOrders.createdBy))).limit(1);
  const lines = await salesTx(ctx).select().from(salesQuoteLines).where(eq(salesQuoteLines.quoteId, id)).orderBy(asc(salesQuoteLines.lineNo));
  const worked = await amountsForRead(ctx, { ...row, ...row.stored }, lines);
  const who = await principalsOf(ctx, row.emailedBy === null ? [] : [row.emailedBy]);
  return { ...row, emailedAt: row.emailedAt?.toISOString() ?? null, emailedBy: row.emailedBy === null ? null : who(row.emailedBy),
    status: row.status as SalesQuoteStatus, partyName: await partyName(ctx, row.partyId), orderId: order?.id ?? null,
    amounts: worked.amounts, texts: await quoteTexts(ctx, id), lines: (await labelled(ctx, worked.lines)).map((l) => ({ id: l.id, lineNo: l.lineNo, itemId: l.itemId, sku: l.sku,
      name: l.name, qty: l.qty, rate: l.rate, discountPercent: l.discountPercent, amounts: l.amounts })) };
}

/** A draft written whole: a new one (`id` null), or one rewritten, its lines replaced. Answers its id. */
async function drafted(ctx: Ctx, id: string | null, input: In<typeof createQuote>): Promise<string> {
  checkDate(input.businessDate, today());
  await refuseCounterCustomer(ctx, input.partyId);
  await sellingTo(ctx, input.partyId);
  const lines = await checkedLines(ctx, input.lines);
  const texts = await resolvedTexts(input.texts, () => (id === null ? Promise.resolve([]) : quoteTexts(ctx, id)), lines.length);
  const tx = salesTx(ctx);
  const head = { partyId: input.partyId, businessDate: input.businessDate, validUntil: input.validUntil, notes: input.notes };
  if (id !== null) {
    await tx.update(salesQuotes).set(head).where(eq(salesQuotes.id, id));
    await tx.delete(salesQuoteLines).where(eq(salesQuoteLines.quoteId, id));
    await tx.delete(salesQuoteTexts).where(eq(salesQuoteTexts.quoteId, id));
  }
  const quoteId = id ?? (await insertOne(tx.insert(salesQuotes).values(head).returning({ id: salesQuotes.id }))).id;
  await tx.insert(salesQuoteLines).values(lines.map((l) => ({ ...l, quoteId })));
  if (texts.length > 0) await tx.insert(salesQuoteTexts).values(texts.map((t) => ({ ...t, quoteId })));
  return quoteId;
}

/** POST /sales/quotes (sales:write): a draft. */
export async function addQuote(ctx: Ctx, input: In<typeof createQuote>): Promise<Out<typeof createQuote>> {
  return { id: await drafted(ctx, null, input) };
}

/** PUT /sales/quotes/:id (sales:write): a draft, rewritten whole. */
export async function changeQuote(ctx: Ctx, { id, ...input }: In<typeof updateQuote>): Promise<Out<typeof updateQuote>> {
  mayEdit('quote', (await quoteOf(ctx, id, 'sales:write', true)).status);
  await drafted(ctx, id, input);
  return {};
}

/** DELETE /sales/quotes/:id (sales:write): a draft only. */
export async function dropQuote(ctx: Ctx, { id }: In<typeof deleteQuote>): Promise<Out<typeof deleteQuote>> {
  const now = await quoteOf(ctx, id, 'sales:write', true);
  mayEdit('quote', now.status);
  await salesTx(ctx).delete(salesQuotes).where(eq(salesQuotes.id, id));
  // With a booking standing, nothing is left to chase; without one the lead keeps its follow-up (ADR-007 §12).
  if (now.leadId !== null) {
    await holdLead(ctx, now.leadId);
    if (await otherLiveBooking(ctx, now.leadId)) await endFollowUps(ctx, now.leadId);
  }
  return {};
}

/** POST /sales/quotes/:id/send (sales:write): its number is drawn as the last step (§3). */
export async function sendQuoteNow(ctx: Ctx, { id }: In<typeof sendQuote>): Promise<Out<typeof sendQuote>> {
  const now = await quoteOf(ctx, id, 'sales:write', true);
  mayMove('quote', now.status, 'sent');
  checkDate(now.businessDate, today());
  await holdPeriod(ctx, now.businessDate);
  // Its amounts are frozen as it's sent (the architect on RAD-112): what the party was offered, never worked out again.
  const tx = salesTx(ctx);
  const lines = await tx.select({ id: salesQuoteLines.id, itemId: salesQuoteLines.itemId, qty: salesQuoteLines.qty, rate: salesQuoteLines.rate,
    discountPercent: salesQuoteLines.discountPercent }).from(salesQuoteLines).where(eq(salesQuoteLines.quoteId, id))
    .orderBy(asc(salesQuoteLines.lineNo));
  const a = await amountsOf(ctx, now.partyId, now.businessDate, lines);
  for (const [i, l] of lines.entries()) {
    const priced = a.lines[i];
    if (priced !== undefined) await tx.update(salesQuoteLines).set(frozenLine(priced)).where(eq(salesQuoteLines.id, l.id));
  }
  const number = await nextNumber(ctx, QUOTE_SERIES, now.businessDate);
  await tx.update(salesQuotes).set({ status: 'sent', number, ...frozenHeader(a) }).where(eq(salesQuotes.id, id));
  return { number };
}

/** POST /sales/quotes/:id/accept (sales:write): a draft order with the quote's lines, not dated before it (§4). */
export async function acceptQuoteNow(ctx: Ctx, { id, businessDate }: In<typeof acceptQuote>): Promise<Out<typeof acceptQuote>> {
  const now = await quoteOf(ctx, id, 'sales:write', true);
  mayMove('quote', now.status, 'accepted');
  checkDate(businessDate, today(), { date: now.businessDate, what: 'quote' });
  const tx = salesTx(ctx);
  const lines = await tx.select({ lineNo: salesQuoteLines.lineNo, itemId: salesQuoteLines.itemId, qty: salesQuoteLines.qty,
    rate: salesQuoteLines.rate, discountPercent: salesQuoteLines.discountPercent }).from(salesQuoteLines)
    .where(eq(salesQuoteLines.quoteId, id)).orderBy(asc(salesQuoteLines.lineNo));
  await tx.update(salesQuotes).set({ status: 'accepted' }).where(eq(salesQuotes.id, id));
  if (now.leadId !== null) await endFollowUps(ctx, now.leadId);
  // The order is priced as one made directly (auditor-2 on #254): its party's list, and each line's rate in it on the
  // order's date, or on the quote's day where that is lower (D-075), filled here, never from input (RAD-113).
  const { priceListId, lines: listed } = await priced(ctx, now.partyId, businessDate, lines, { id, madeOn: today() });
  const order = await insertOne(tx.insert(salesOrders).values({ partyId: now.partyId, quoteId: id, businessDate, notes: now.notes, priceListId,
    ...await partyShipTo(ctx, now.partyId) })
    .returning({ id: salesOrders.id }));
  await tx.insert(salesOrderLines).values(listed.map((l) => ({ ...l, orderId: order.id })));
  // Its sections and notes go with it, in the same places: the order's lines are the quote's, in the same order.
  const texts = await tx.select({ afterLine: salesQuoteTexts.afterLine, seq: salesQuoteTexts.seq, kind: salesQuoteTexts.kind, text: salesQuoteTexts.text })
    .from(salesQuoteTexts).where(eq(salesQuoteTexts.quoteId, id));
  if (texts.length > 0) await tx.insert(salesOrderTexts).values(texts.map((t) => ({ ...t, orderId: order.id })));
  return { orderId: order.id };
}

/** POST /sales/quotes/:id/close (sales:write): declined, or expired. */
export async function closeQuoteNow(ctx: Ctx, { id, outcome }: In<typeof closeQuote>): Promise<Out<typeof closeQuote>> {
  const now = await quoteOf(ctx, id, 'sales:write', true);
  mayMove('quote', now.status, outcome);
  await salesTx(ctx).update(salesQuotes).set({ status: outcome }).where(eq(salesQuotes.id, id));
  // A lead has one live quotation at most, and this was it, so only a live booking still keeps it converted (D-013).
  if (now.leadId !== null) {
    await holdLead(ctx, now.leadId);
    if (await otherLiveBooking(ctx, now.leadId)) await endFollowUps(ctx, now.leadId);
    else await backToInterested(ctx, now.leadId, `Quotation ${now.number ?? ''} ${outcome}`, today(), true);
  }
  return {};
}

