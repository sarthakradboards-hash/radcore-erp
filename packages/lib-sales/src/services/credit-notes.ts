// Credit notes' drafts (M3-10, RAD-114; ADR-007 §6): a note against one posted invoice (or, value only, one opening
// invoice from Vyapar, RAD-166), value only or goods back into
// a place, line by line against what's left of the invoice (`exceeds_invoice`). Its figures are worked out here, for
// the draft's check and again at posting under the invoice's lock (credit-note-post.ts). Whose a note is: its invoice's
// owner (ADR-007 §7), whoever drafts it.
import { after, creditNoteLines, creditNotes, deliveryLines, invoiceLines, invoices, salesTx } from '@radcore/db/sales';
import { listFilterOf, creditApplicationsOf, refundsOf, getCompanyProfile, moneyAccountRefusal, openingDocumentById, openingInvoiceToCredit, paidOf } from '@radcore/lib-accounts';
import { addDays, dec, type In, type Money, type Out, roundMoney } from '@radcore/lib-common';
import { AppError, type Ctx, cursorOf, DATED_PAGE_KEY, insertOne, listScope, rowOf, today } from '@radcore/lib-platform';
import { gstRateFor } from '@radcore/lib-gst';
import { checkPlace, checkQuantity, itemLabels, refuseUnstocked } from '@radcore/lib-stock';
import { and, asc, desc, eq } from 'drizzle-orm';
import { datedPage, partyName } from './party-names.ts';
import type { createCreditNote, getCreditNote, listCreditNotes } from '../contract.ts';
import { creditLine, refundRoom, type CreditFigures } from './credit-note-rules.ts';
import { creditedOf, type Picks, picksOf, returnedOf } from './delivered.ts';
import { swapped } from './swapped.ts';
import { checkDate } from './document-rules.ts';
import { atPath, checkConditions, checkStillOut, labelled } from './document-lines.ts';

type Status = 'draft' | 'posted' | 'cancelled';
type Kind = 'value' | 'goods';
/** A drafted line, as the contract takes it and the draft stores it. */
export type NoteLineIn = { invoiceLineId?: string | undefined; openingInvoiceLineId?: string | undefined; itemId?: string | undefined; qty?: string | undefined; taxable?: string | undefined;
  batches?: Picks['batches'] | undefined; serials?: string[] | undefined; conditions?: Picks['conditions'] };

const header = { id: creditNotes.id, number: creditNotes.number, kind: creditNotes.kind, invoiceId: creditNotes.invoiceId,
  openingInvoiceId: creditNotes.openingInvoiceId, partyId: creditNotes.partyId, businessDate: creditNotes.businessDate, status: creditNotes.status, total: creditNotes.total };
const notOnSource = (path: (string | number)[], message: string) =>
  new AppError('not_on_source', 'That isn’t on this invoice', [{ path, code: 'not_on_source', message }]);

/** The note, locked when it's to be written, within the principal's scope for `permission` (else not_found). */
export async function noteOf(ctx: Ctx, id: string, permission: string, forUpdate = false) {
  const row = await rowOf(salesTx(ctx).select().from(creditNotes).where(eq(creditNotes.id, id)), forUpdate, 'There is no such credit note');
  ctx.see(permission, { owner: row.owner });
  return row;
}

/** The invoice a note credits, posted, within the principal's scope for `permission` (a note is its invoice's owner's);
 * locked as a note posts, so two notes of one invoice, or a note and the invoice's cancellation, take turns over what's
 * left of it (ADR-006 §1's documents step). */
export async function invoiceToCredit(ctx: Ctx, invoiceId: string, permission: string, forUpdate = false) {
  const sel = salesTx(ctx).select().from(invoices).where(eq(invoices.id, invoiceId));
  const [inv] = forUpdate ? await sel.for('update') : await sel;
  if (inv === undefined) {
    throw new AppError('not_found', 'There is no such invoice', [{ path: ['invoiceId'], code: 'unknown', message: 'Choose an invoice' }]);
  }
  ctx.see(permission, { owner: inv.owner });
  if (inv.status !== 'posted') {
    throw new AppError('invoice_cancelled', `This invoice is ${inv.status}: only a posted invoice is credited`,
      [{ path: ['invoiceId'], code: 'wrong_status', message: 'Choose a posted invoice' }]);
  }
  return inv;
}
type Invoice = Awaited<ReturnType<typeof invoiceToCredit>>;

/** What's still unpaid of what a note credits: its total less what's been paid or credited against it. */
export async function unpaidOf(ctx: Ctx, { table, id, total }: Pick<Source, 'table' | 'id' | 'total'>): Promise<Money> {
  return roundMoney(dec(total).minus(dec((await paidOf(ctx, table, [id])).get(id)?.paid ?? '0')));
}

/** Goods back come in batches and serials the invoice line's delivery took, that haven't come back yet. */
async function checkPicks(ctx: Ctx, deliveryLineId: string, l: NoteLineIn, n: number): Promise<void> {
  const [line] = await swapped(ctx, await salesTx(ctx).select({ id: deliveryLines.id, picks: deliveryLines.picks }).from(deliveryLines)
    .where(eq(deliveryLines.id, deliveryLineId)));
  if (line === undefined) throw new Error(`delivery line ${deliveryLineId} is missing`);
  checkStillOut(l, picksOf(line.picks), (await returnedOf(ctx, [line])).get(line.id), n, 'hasn’t come back', notOnSource);
  checkConditions(l.serials ?? [], l.conditions, n);
}

/**
 * A note's lines against its invoice, with every figure posting writes: each names one of the invoice's lines, once;
 * goods back in a quantity its item's unit allows, from batches and serials still out; and each credit within what
 * standing notes have left of the line (credit-note-rules.ts). Reads only.
 */
export async function noteFigures(ctx: Ctx, inv: Invoice, kind: Kind, lines: readonly NoteLineIn[]) {
  const billed = new Map((await salesTx(ctx).select().from(invoiceLines).where(eq(invoiceLines.invoiceId, inv.id))).map((l) => [l.id, l]));
  const credited = await creditedOf(ctx, [...billed.keys()]);
  const intraState = inv.placeOfSupply === inv.issuerStateCode;
  const seen = new Set<string>();
  const out: Figures[] = [];
  for (const [n, l] of lines.entries()) {
    const il = billed.get(l.invoiceLineId ?? '');
    if (il === undefined || seen.has(il.id)) {
      throw notOnSource(['lines', n, 'invoiceLineId'], il === undefined ? 'Choose one of the invoice’s lines' : 'Name each line once');
    }
    seen.add(il.id);
    const was = credited.get(il.id);
    const m = (x: string | null) => dec(x ?? '0');
    const left = { qty: dec(il.qty).minus(dec(was?.qty ?? '0')), taxable: m(il.taxable).minus(m(was?.taxable ?? null)),
      cgst: m(il.cgst).minus(m(was?.cgst ?? null)), sgst: m(il.sgst).minus(m(was?.sgst ?? null)),
      igst: m(il.igst).minus(m(was?.igst ?? null)), cost: m(il.cost).minus(m(was?.cost ?? null)) };
    // The cap first (exceeds_invoice), then where goods back come from.
    const back = kind === 'goods' ? { qty: l.qty ?? '0' } : { taxable: l.taxable ?? '0' };
    const figures = creditLine(left, back, il.gstRate ?? '0', intraState, n);
    if (kind === 'goods') {
      await checkQuantity(ctx, il.itemId, l.qty ?? '0').catch(atPath(['lines', n, 'qty']));
      await checkPicks(ctx, il.deliveryLineId, l, n);
    }
    // Its invoice line's supply kind (RAD-154): a posted line always has one, so '' would be refused, never guessed.
    out.push({ ...figures, lineNo: n + 1, line: l, itemId: il.itemId, gstRate: il.gstRate ?? '0', gstRateSource: il.gstRateSource ?? '',
      supplyKind: il.supplyKind ?? '', hsn: null });
  }
  // Goods back are stock coming in: a service line (a non-stocked item, ADR-011 §6) has none, so it's refused here, not only at posting.
  if (kind === 'goods') await refuseUnstocked(ctx, out);
  return out;
}

type Figures = CreditFigures & { lineNo: number; line: NoteLineIn; itemId: string; gstRate: string; gstRateSource: string;
  supplyKind: string; hsn: string | null };

/** Nobody owns a document from Vyapar, so only those who see all records see its notes (the architect on RAD-166). */
const OPENING_OWNER = 'system:opening';

/** A note's lines against an opening invoice (RAD-166): each names one of its rate lines, once, and an item, for the
 * GST return's HSN and unit. The tax is at the rate Vyapar billed, split by our state into equal halves: an odd paisa
 * isn't credited as GST.
 * Reads only. */
async function openingFigures(ctx: Ctx, inv: Awaited<ReturnType<typeof openingInvoiceToCredit>>, intraState: boolean, on: string,
  lines: readonly NoteLineIn[]): Promise<Figures[]> {
  const billed = new Map(inv.lines.map((l) => [l.id, l]));
  const credited = new Map((await openingDocumentById(ctx, { type: 'invoice', id: inv.id })).lines.map((l) => [l.id, l.left]));
  const labels = await itemLabels(ctx, lines.map((l) => l.itemId ?? ''));
  const seen = new Set<string>();
  const out: Figures[] = [];
  for (const [n, l] of lines.entries()) {
    const ol = billed.get(l.openingInvoiceLineId ?? '');
    const left = credited.get(ol?.id ?? '');
    if (ol === undefined || left === undefined || left === null || seen.has(ol.id)) {
      throw notOnSource(['lines', n, 'openingInvoiceLineId'], seen.has(ol?.id ?? '') ? 'Name each line once' : 'Choose one of the invoice’s lines');
    }
    seen.add(ol.id);
    const item = labels.get(l.itemId ?? '');
    if (item === undefined) throw new AppError('not_found', 'There is no such item', [{ path: ['lines', n, 'itemId'], code: 'unknown', message: 'Choose an item' }]);
    const rate = dec(ol.gstRate);
    // At 0% the rate can't say whether it's nil-rated, exempt or outside GST: the item's HSN does.
    const kind = rate.gt(0) ? 'taxable' : (await gstRateFor(ctx, item.hsn, on)).supplyKind;
    if (rate.isZero() && kind === 'taxable') throw notOnSource(['lines', n, 'itemId'], 'This item is taxable: choose one that is nil-rated or exempt, as the invoice line is');
    const half = dec(left.tax).div(2).toDecimalPlaces(2, 1);
    const of = (x: Parameters<typeof roundMoney>[0]) => (intraState ? x : '0');
    const figures = creditLine({ qty: '0', taxable: left.taxable, cgst: of(half), sgst: of(half), igst: intraState ? '0' : left.tax, cost: '0' },
      { taxable: l.taxable ?? '0' }, ol.gstRate, intraState, n);
    out.push({ ...figures, lineNo: n + 1, line: l, itemId: l.itemId ?? '', gstRate: ol.gstRate, gstRateSource: `Vyapar invoice ${inv.number}`,
      supplyKind: kind, hsn: item.hsn });
  }
  return out;
}

/** What a note credits: its party and owner, what it can still be unpaid of, the earliest date a note of it may bear, the
 * date section 34 counts from, and its lines' figures. */
export type Source = { table: 'invoices' | 'opening_invoices'; id: string; partyId: string; owner: string; total: string; intraState: boolean;
  issuerStateCode: string | null; from: { date: string; what: string }; lateFrom: string;
  figures: (kind: Kind, lines: readonly NoteLineIn[]) => Promise<Figures[]> };

/** The posted invoice or the opening invoice a note names, within the principal's scope for `permission`; `on` is the
 * note's date. Locked as a note posts. */
export async function sourceOf(ctx: Ctx, note: { invoiceId?: string | null | undefined; openingInvoiceId?: string | null | undefined },
  permission: string, on: string, forUpdate = false): Promise<Source> {
  if (note.openingInvoiceId == null) {
    const inv = await invoiceToCredit(ctx, note.invoiceId ?? '', permission, forUpdate);
    return { table: 'invoices', id: inv.id, partyId: inv.partyId, owner: inv.owner, total: inv.total, intraState: inv.placeOfSupply === inv.issuerStateCode,
      issuerStateCode: null, from: { date: inv.businessDate, what: 'invoice' }, lateFrom: inv.businessDate,
      figures: (kind, lines) => noteFigures(ctx, inv, kind, lines) };
  }
  ctx.see(permission, { owner: OPENING_OWNER });
  const inv = await openingInvoiceToCredit(ctx, note.openingInvoiceId, forUpdate);
  const { company } = await getCompanyProfile(ctx);
  if (company === null) throw new AppError('company_profile_incomplete', 'Set the company’s GSTIN, address and state before crediting');
  const intraState = inv.placeOfSupply === company.stateCode;
  return { table: 'opening_invoices', id: inv.id, partyId: inv.partyId, owner: OPENING_OWNER, total: inv.total, intraState,
    issuerStateCode: company.stateCode,
    // Its entry is dated the day before the cut-over; earlier months are filed from Vyapar. Section 34 counts from Vyapar's date.
    from: { date: addDays(inv.businessDate, 1), what: 'cut-over' }, lateFrom: inv.documentDate,
    figures: (_kind, lines) => openingFigures(ctx, inv, intraState, on, lines) };
}

/** GET /sales/credit-notes (sales:read): newest first, a page at a time, the principal's own when that's their scope. */
export async function listCreditNotesPage(ctx: Ctx, input: In<typeof listCreditNotes>): Promise<Out<typeof listCreditNotes>> {
  const key = cursorOf(DATED_PAGE_KEY, input.after);
  const rows = await salesTx(ctx).select({ ...header, createdAt: creditNotes.createdAt }).from(creditNotes).where(and(
    input.filter.status === undefined ? undefined : eq(creditNotes.status, input.filter.status),
    input.filter.invoiceId === undefined ? undefined : eq(creditNotes.invoiceId, input.filter.invoiceId),
    input.filter.openingInvoiceId === undefined ? undefined : eq(creditNotes.openingInvoiceId, input.filter.openingInvoiceId),
    input.filter.partyId === undefined ? undefined : eq(creditNotes.partyId, input.filter.partyId),
    await listFilterOf(ctx, { number: creditNotes.number, partyId: creditNotes.partyId, date: creditNotes.businessDate }, input.filter),
    listScope(ctx, 'sales:read', creditNotes.owner),
    after([creditNotes.businessDate, creditNotes.createdAt, creditNotes.id], key && [key.date, key.at, key.id], 'desc'),
  )).orderBy(desc(creditNotes.businessDate), desc(creditNotes.createdAt), desc(creditNotes.id)).limit(input.limit + 1);
  const { items, next } = await datedPage(ctx, rows, input.limit);
  return { items: items.map((r) => ({ ...r, kind: r.kind as Kind, status: r.status as Status })), next };
}

/** GET /sales/credit-notes/:id (sales:read), but for where its approval stands (credit-note-post.ts's getCreditNoteById). */
export async function creditNoteShown(ctx: Ctx, { id }: In<typeof getCreditNote>): Promise<Omit<Out<typeof getCreditNote>, 'approval'>> {
  const c = await noteOf(ctx, id, 'sales:read');
  const lines = await salesTx(ctx).select().from(creditNoteLines).where(eq(creditNoteLines.creditNoteId, id)).orderBy(asc(creditNoteLines.lineNo));
  // A note applies only to its own invoice (F9), so each document's number is that invoice's.
  const applied = await creditApplicationsOf(ctx, 'credit_notes', id);
  const sourceId = c.invoiceId ?? c.openingInvoiceId;
  const [inv] = applied.length === 0 ? [] : c.invoiceId === null
    ? [{ number: (await openingInvoiceToCredit(ctx, sourceId ?? '')).number, owner: OPENING_OWNER }]
    : await salesTx(ctx).select({ number: invoices.number, owner: invoices.owner }).from(invoices).where(eq(invoices.id, c.invoiceId));
  // The note is its invoice's owner's (ADR-007 §7), so a reader who saw the note sees its invoice.
  if (inv !== undefined) ctx.see('sales:read', { owner: inv.owner });
  const applications = applied.map((a) => ({ ...a, documentNumber: a.documentId === sourceId ? inv?.number ?? null : null }));
  const refunds = ctx.can('payments:read') ? await refundsOf(ctx, 'credit_notes', id) : [];
  return { applications, refunds, id: c.id, number: c.number, kind: c.kind as Kind, invoiceId: c.invoiceId, openingInvoiceId: c.openingInvoiceId, partyId: c.partyId, partyName: await partyName(ctx, c.partyId),
    businessDate: c.businessDate, status: c.status as Status, total: c.total, locationId: c.locationId, reason: c.reason,
    refund: c.refundAmount === null || c.refundAccountId === null ? null : { amount: roundMoney(c.refundAmount), accountId: c.refundAccountId },
    late: c.late, taxable: c.taxable, cgst: c.cgst, sgst: c.sgst, igst: c.igst, roundOff: c.roundOff, amountsNote: null,
    lines: (await labelled(ctx, lines)).map((l) => ({ id: l.id, lineNo: l.lineNo, invoiceLineId: l.invoiceLineId, openingInvoiceLineId: l.openingInvoiceLineId, itemId: l.itemId,
      sku: l.sku, name: l.name, qty: l.qty, taxable: l.taxable,
      gstRate: l.gstRate, gstRateSource: l.gstRateSource, cgst: l.cgst, sgst: l.sgst, igst: l.igst, lineTotal: l.lineTotal, cost: l.cost,
      ...(l.picks === null ? { batches: [], serials: [], conditions: [] } : { ...picksOf(l.picks), conditions: picksOf(l.picks).conditions ?? [] }) })) };
}

/** POST /sales/credit-notes (credit_notes:write): a draft against a posted invoice the principal may see. */
export async function addCreditNote(ctx: Ctx, input: In<typeof createCreditNote>): Promise<Out<typeof createCreditNote>> {
  const source = await sourceOf(ctx, input, 'credit_notes:write', input.businessDate);
  checkDate(input.businessDate, today(), source.from);
  // A returned vehicle is held for inspection: with any serialised line, the place is a rejects one (D-036).
  if (input.locationId !== null) await checkPlace(ctx, input.locationId, { rejects: input.lines.some((l) => (l.serials ?? []).length > 0) });
  const figures = await source.figures(input.kind, input.lines);
  const total = roundMoney(figures.reduce((s, f) => s.plus(dec(f.lineTotal)), dec('0')).toDecimalPlaces(0));
  // A counter refund only of what's left once the note settles its invoice, said to the maker now (the RAD-114 note);
  // posting checks it again under the invoice's lock.
  if (input.refund !== null) {
    refundRoom(total, await unpaidOf(ctx, source), input.refund.amount);
    // Paid from Cash or a bank account (lib-accounts' rule, which the refund's posting applies too).
    const refused = await moneyAccountRefusal(ctx, input.refund.accountId);
    if (refused !== null) throw new AppError('not_money_account', refused, [{ path: ['refund', 'accountId'], code: 'not_money_account', message: refused }]);
  }
  const tx = salesTx(ctx);
  const row = await insertOne(tx.insert(creditNotes).values({ kind: input.kind, invoiceId: input.invoiceId ?? null,
    openingInvoiceId: input.openingInvoiceId ?? null, partyId: source.partyId, owner: source.owner,
    businessDate: input.businessDate, locationId: input.locationId, reason: input.reason, refundAmount: input.refund?.amount ?? null,
    refundAccountId: input.refund?.accountId ?? null }).returning({ id: creditNotes.id }));
  await tx.insert(creditNoteLines).values(figures.map((f) => ({ creditNoteId: row.id, lineNo: f.lineNo, invoiceLineId: f.line.invoiceLineId ?? null,
    openingInvoiceLineId: f.line.openingInvoiceLineId ?? null, itemId: f.itemId, qty: f.line.qty ?? null, taxable: input.kind === 'value' ? f.taxable : null,
    picks: input.kind === 'goods' ? { batches: f.line.batches ?? [], serials: f.line.serials ?? [], conditions: f.line.conditions ?? [] } : null })));
  return row;
}

/** The drafted lines, as approval shows them and posting reads them. */
export async function draftedLines(ctx: Ctx, id: string): Promise<NoteLineIn[]> {
  const rows = await salesTx(ctx).select().from(creditNoteLines).where(eq(creditNoteLines.creditNoteId, id)).orderBy(asc(creditNoteLines.lineNo));
  return rows.map((r) => r.openingInvoiceLineId !== null ? { openingInvoiceLineId: r.openingInvoiceLineId, itemId: r.itemId, taxable: roundMoney(r.taxable ?? '0') }
    : r.picks === null ? { invoiceLineId: r.invoiceLineId ?? '', taxable: roundMoney(r.taxable ?? '0') }
    : { invoiceLineId: r.invoiceLineId ?? '', qty: r.qty ?? '0', ...picksOf(r.picks) });
}
