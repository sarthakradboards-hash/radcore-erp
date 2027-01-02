// Approving, posting and cancelling a credit note (M3-10, RAD-114; ADR-007 §6; ADR-006 §1, §4, §6, F9, F25, F26). Every
// note is approved by someone else (credit_notes:approve, with the second factor, D-19), and the approval's approved()
// posts it. In ADR-006 §1's order: the period (the spec's lockFirst), the note (the approval's read), then its
// invoice, so two notes of one invoice, or a note and the invoice's cancellation, take turns; the party for a counter
// refund; then the stock engine's, the entry, the number last. A note with a counter refund posts two documents, so it
// takes its stock and then every series' turn up front (holdSeries: JV, then PV, then CN), before either posts. The entry (F9): Dr Sales, Dr Output GST (or GST Borne on Late Credit Notes past section 34's limit, F25), Cr
// Debtors for the total, the round-off, and for goods back Dr Stock in Hand, Cr COGS at the value they went out at,
// their units `returned` (RC-128). The note then applies to its invoice, as far as the invoice is unpaid, and pays the
// counter refund drafted with it (F26).
import { creditNoteLines, creditNotes, salesTx, invoices } from '@radcore/db/sales';
import {
  applyCredit, getPartyById, holdParty, holdPeriod, JOURNAL_SERIES, lockPeriod, PAYMENT_SERIES, postEntry, refundCredit, reverseEntriesOf, type JournalLine, openingInvoiceNumbers, partyNames } from '@radcore/lib-accounts';
import { dec, type In, type Out, quantityString, roundMoney, roundRate } from '@radcore/lib-common';
import {
  AppError, type ApprovalSpec, awaitingApproval, type Ctx, defineSeries, defineSetting, found, holdSeries, nextNumber, principalId,
  requestApproval, today, withdrawPending, wrongStatus, aboutEach, readableIds } from '@radcore/lib-platform';
import { checkPlace, holdStock, postStock, reverseStock, type PostedMovement } from '@radcore/lib-stock';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { cancelCreditNote, deleteCreditNote, getCreditNote, requestCreditNoteApproval } from '../contract.ts';
import { takeBackOnNote, undoCommission } from './commission.ts';
import { isLate, isMonthDay, refundRoom } from './credit-note-rules.ts';
import { creditNoteShown, draftedLines, type NoteLineIn, noteOf, sourceOf, unpaidOf } from './credit-notes.ts';
import type { Picks } from './swapped.ts';
import { unitsBack } from './document-lines.ts';
import { checkDate } from './document-rules.ts';
import { plain } from './invoice-post.ts';
import { totalsOf } from './invoice-rules.ts';

type Kind = 'value' | 'goods';

/** Credit notes' numbers (ADR-007 §3): CN/26-27/00001, drawn when a note posts. */
export const CREDIT_NOTE_SERIES = defineSeries('sales.credit_note', 'CN', { digits: 5, label: 'Credit notes' });
/** Section 34(2)'s limit (CA-10): a note dated after this month and day following its invoice's financial year can't
 * cut output tax. A setting, so a change in the law needs no release. */
export const CREDIT_NOTE_TAX_DEADLINE = defineSetting('sales.credit_note_tax_deadline',
  z.string().refine(isMonthDay, 'A month and day, as MM-DD'), '11-30', {
    label: 'Credit note tax deadline',
    description: 'A credit note dated after this month and day (MM-DD) following its invoice’s financial year doesn’t reduce output tax.',
    input: { kind: 'text' },
  });

/** What the approver sees and approves: the note as drafted, and the amounts it will post, worked out as posting works
 * them (the architect on RAD-114, (a)). Another note posting on the invoice can change them (a goods-back share of
 * what's left, or tax capped at what's left), and then the decision answers version_changed: the approver looks again
 * at the money that will post. `amounts` is null while the invoice or lines refuse the note, as posting would; once posted, it's
 * the amounts stored as it posted, which are the ones approved. */
type NoteVersion = { invoiceId: string | null; openingInvoiceId?: string; kind: string; businessDate: string; locationId: string | null; reason: string;
  refund: { amount: string; accountId: string } | null;
  lines: { invoiceLineId: string | null; openingInvoiceLineId?: string; itemId?: string; qty: string | null; taxable: string | null; batches: { batchId: string | null; qty: string }[]; serials: string[]; conditions?: NonNullable<Picks['conditions']> }[];
  amounts: { taxable: string; cgst: string; sgst: string; igst: string; total: string; late: boolean } | null };

/** The entry (ADR-006 §6, F9, F25, F26). Lines of 0 are left out. */
function entryLines(partyId: string, t: ReturnType<typeof totalsOf>, late: boolean, moved: readonly PostedMovement[]): JournalLine[] {
  const tax = roundMoney(dec(t.cgst).plus(dec(t.sgst)).plus(dec(t.igst)));
  const stock: JournalLine[] = moved.filter((m) => m.direction === 'in')
    .map((m) => ({ account: { system: 'stock' }, itemId: m.itemId, locationId: m.locationId, debit: m.value }));
  const cost = roundMoney(stock.reduce((s, l) => s.plus(dec(l.debit ?? '0')), dec('0')));
  const lines: JournalLine[] = [
    { account: { system: 'sales' }, debit: t.taxable },
    ...(late ? [{ account: { system: 'late_cn_gst' }, debit: tax }] : [
      { account: { system: 'output_cgst' }, debit: t.cgst },
      { account: { system: 'output_sgst' }, debit: t.sgst },
      { account: { system: 'output_igst' }, debit: t.igst }]),
    { account: { system: 'debtors' }, partyId, credit: t.total },
    // The round-off takes the total down when it's negative: then the customer is owed less, a credit (F26).
    dec(t.roundOff).isNegative() ? { account: { system: 'round_off' }, credit: roundMoney(dec(t.roundOff).abs()) }
      : { account: { system: 'round_off' }, debit: t.roundOff },
    ...stock,
    { account: { system: 'cogs' }, credit: cost },
  ];
  return lines.filter((l) => dec(l.debit ?? l.credit ?? '0').gt(0));
}

/** Posts an approved draft. The engine has held the period (lockFirst), then locked the note's row (version). */
async function postNote(ctx: Ctx, id: string): Promise<void> {
  const tx = salesTx(ctx);
  const dated = await found(tx.select({ businessDate: creditNotes.businessDate }).from(creditNotes).where(eq(creditNotes.id, id)), 'There is no such credit note');
  await holdPeriod(ctx, dated.businessDate);
  const note = await found(tx.select().from(creditNotes).where(eq(creditNotes.id, id)).for('update'), 'There is no such credit note');
  // The approver's: the approval's read found it within their scope too.
  ctx.see('credit_notes:approve', { owner: note.owner });
  if (note.status !== 'draft') throw wrongStatus('credit note', note.status, 'posted');
  // ADR-006 §1's documents step: the invoice, locked, and what's left of it read again under that lock.
  const source = await sourceOf(ctx, note, 'credit_notes:approve', note.businessDate, true);
  // ADR-006 §1's step 3: a counter refund's cash limit takes the party, so it's taken here, before the stock engine's
  // positions (step 4), as a delivery to the same party takes them (auditor-2 on #273); the refund then re-takes it.
  if (note.refundAmount !== null) await holdParty(ctx, note.partyId);
  checkDate(note.businessDate, today(), source.from);
  const figures = await source.figures(note.kind as Kind, await draftedLines(ctx, id));
  // A returned vehicle is held for inspection: with any serialised line, the place is a rejects one (D-036).
  if (note.locationId !== null) await checkPlace(ctx, note.locationId, { rejects: figures.some((f) => (f.line.serials ?? []).length > 0) });
  // ADR-006 §1 for a save that posts several documents (the architect on RAD-115): the note and its refund draw CN and
  // PV, so their turns are taken here in seriesOrder, after the goods' stock, never CN and then PV as they're drawn.
  if (note.refundAmount !== null) {
    if (note.locationId !== null) {
      await holdStock(ctx, figures.map((f) => ({ itemId: f.itemId, locationId: note.locationId ?? '', serials: f.line.serials ?? [] })));
    }
    await holdSeries(ctx, [JOURNAL_SERIES, CREDIT_NOTE_SERIES, PAYMENT_SERIES]);
  }
  const totals = totalsOf(figures);
  const late = isLate(note.businessDate, source.lateFrom, ctx.settings.get(CREDIT_NOTE_TAX_DEADLINE));
  const lineIds = new Map((await tx.select({ id: creditNoteLines.id, lineNo: creditNoteLines.lineNo }).from(creditNoteLines)
    .where(eq(creditNoteLines.creditNoteId, id)).orderBy(asc(creditNoteLines.lineNo))).map((l) => [l.lineNo, l.id]));
  // Goods come back at the value they went out at, in their batches, each unit `returned`, its sale cleared (RC-128).
  const moved = note.locationId === null ? [] : await postStock(ctx, { sourceTable: 'credit_notes', sourceId: id, businessDate: note.businessDate,
    ins: figures.map((f) => ({ itemId: f.itemId, locationId: note.locationId ?? '', sourceLineId: lineIds.get(f.lineNo) ?? null,
      qty: quantityString().parse(f.line.qty), value: f.cost, rate: roundRate(dec(f.cost).div(dec(f.line.qty ?? '1'))), batches: f.line.batches ?? [],
      units: unitsBack(f.line.serials ?? [], f.line.conditions), unitEvent: 'returned' as const })) });
  // The lines' figures first: once the note is posted, its lines are fixed (guard_document_line).
  for (const f of figures) {
    await tx.update(creditNoteLines).set({ taxable: f.taxable, gstRate: f.gstRate, gstRateSource: f.gstRateSource, supplyKind: f.supplyKind, hsn: f.hsn,
      cgst: f.cgst, sgst: f.sgst, igst: f.igst, lineTotal: f.lineTotal,
      // What the goods came back at is their movement's (D-105); a value credit moves none.
      cost: moved.find((m) => m.direction === 'in' && m.sourceLineId === lineIds.get(f.lineNo))?.value ?? f.cost })
      .where(and(eq(creditNoteLines.creditNoteId, id), eq(creditNoteLines.lineNo, f.lineNo)));
  }
  const entry = await postEntry(ctx, { kind: 'credit_note', businessDate: note.businessDate, source: { table: 'credit_notes', id },
    lines: entryLines(note.partyId, totals, late, moved) });
  const number = await nextNumber(ctx, CREDIT_NOTE_SERIES, note.businessDate);
  // Kept now: an opening invoice has neither, and a party edited later mustn't change a filed month.
  const frozen = source.table === 'invoices' ? {}
    : { issuerStateCode: source.issuerStateCode, buyerGstin: plain((await getPartyById(ctx, { id: note.partyId })).gstin) };
  await tx.update(creditNotes).set({ ...frozen, status: 'posted', number, postedEntryId: entry.id, late, taxable: totals.taxable, cgst: totals.cgst,
    sgst: totals.sgst, igst: totals.igst, roundOff: totals.roundOff, total: totals.total }).where(eq(creditNotes.id, id));
  await takeBackOnNote(ctx, note, figures.map((f) => ({ itemId: f.itemId, qty: f.line.qty ?? null, taxable: f.taxable })));
  // It settles its invoice as far as the invoice is unpaid (F9); what's left of it is the customer's, to refund (F26).
  const { applied } = refundRoom(totals.total, await unpaidOf(ctx, source), note.refundAmount);
  if (dec(applied).gt(0)) {
    await applyCredit(ctx, { creditTable: 'credit_notes', creditId: id, documentTable: source.table, documentId: source.id, amount: applied,
      businessDate: note.businessDate });
  }
  // A counter refund (F26), part of what was approved, in the same save: the refund's insert locks the note, then the
  // cash limit takes the party (ADR-006 §1). Cash past the day's limit stays a draft with its own cash-limit request,
  // made here by the note's approver, so someone else approves the cash (payments:approve; the architect on RAD-114).
  if (note.refundAmount !== null && note.refundAccountId !== null) {
    await refundCredit(ctx, { creditTable: 'credit_notes', creditId: id, partyId: note.partyId, businessDate: note.businessDate,
      amount: roundMoney(note.refundAmount), accountId: note.refundAccountId, narration: `Refund of credit note ${number}` });
  }
}

/** The credit-note approval (RAD-38): its maker asks (credit_notes:write) and someone else approves (credit_notes:approve);
 * outside both, there's no such note. Approving posts it; posting changes the status, never what was approved. */
export const creditNoteApprovalSpec: ApprovalSpec<NoteVersion> = {
  kind: 'credit-note',
  table: 'credit_notes',
  parts: ['credit_note_lines'],
  // The period's locks first, before the engine locks the note (ADR-006 §1; the architect on RAD-114), refusing nothing:
  // a reject goes through whatever the period says, and posting checks the note's date under the same locks.
  async lockFirst(ctx) {
    await lockPeriod(ctx);
  },
  async about(ctx, rows) {
    const found = await salesTx(ctx).select({ id: creditNotes.id, owner: creditNotes.owner, partyId: creditNotes.partyId, invoice: invoices.number })
      .from(creditNotes).leftJoin(invoices, eq(invoices.id, creditNotes.invoiceId)).where(inArray(creditNotes.id, rows.map((r) => r.recordId)));
    const names = await partyNames(ctx, found.map((n) => n.partyId));
    const openings = await openingInvoiceNumbers(ctx, rows.flatMap((r) => r.version.openingInvoiceId ?? []));
    const byId = new Map(found.map((n) => [n.id, n]));
    return aboutEach(rows, readableIds(found, (owner) => ctx.can('sales:read', { owner })), (v, id) => ({ name: names.get(byId.get(id)?.partyId ?? '') ?? null,
      ref: v.openingInvoiceId === undefined ? byId.get(id)?.invoice ?? null : openings.get(v.openingInvoiceId) ?? null,
      date: v.businessDate, amount: v.amounts?.total ?? null, note: v.reason,
      why: [...(v.amounts?.late === true ? [{ code: 'late', amount: null }] : []), ...(v.refund === null ? [] : [{ code: 'refund', amount: v.refund.amount }])] }));
  },
  async version(ctx, id, { forUpdate }) {
    const sel = salesTx(ctx).select().from(creditNotes).where(eq(creditNotes.id, id));
    const [note] = forUpdate ? await sel.for('update') : await sel;
    if (note === undefined || (!ctx.can('credit_notes:write', { owner: note.owner }) && !ctx.can('credit_notes:approve', { owner: note.owner }))) {
      return null;
    }
    // Whichever of the two keys the reader holds: the note is its invoice's owner's, so either sees the invoice, and the
    // amounts never depend on who reads them. With forUpdate the invoice is locked after the note, as posting locks it.
    const as = ctx.can('credit_notes:approve', { owner: note.owner }) ? 'credit_notes:approve' : 'credit_notes:write';
    // Once posted, the amounts it stored: the very ones worked under the invoice's lock as it posted, and what the engine
    // checks again after approved(); worked out afresh, the note would count against itself.
    const w = note.status === 'draft' ? await worked(ctx, note, as, forUpdate)
      : { totals: { taxable: note.taxable, cgst: note.cgst, sgst: note.sgst, igst: note.igst, total: note.total }, late: note.late };
    // The opening keys only on such a note, so an ordinary one's digest is what it was.
    return { invoiceId: note.invoiceId, ...(note.openingInvoiceId !== null && { openingInvoiceId: note.openingInvoiceId }), kind: note.kind, businessDate: note.businessDate, locationId: note.locationId, reason: note.reason,
      refund: note.refundAmount === null || note.refundAccountId === null ? null
        : { amount: roundMoney(note.refundAmount), accountId: note.refundAccountId },
      lines: (await draftedLines(ctx, id)).map((l: NoteLineIn) => ({ invoiceLineId: l.invoiceLineId ?? null,
        ...(l.openingInvoiceLineId !== undefined && { openingInvoiceLineId: l.openingInvoiceLineId, itemId: l.itemId ?? '' }), qty: l.qty ?? null,
        taxable: l.taxable ?? null, batches: l.batches ?? [], serials: l.serials ?? [],
        // Only where units say one, so an older note's digest is what it was.
        ...(l.conditions !== undefined && l.conditions.length > 0 && { conditions: l.conditions }) })),
      amounts: w instanceof AppError ? null : { taxable: w.totals.taxable, cgst: w.totals.cgst, sgst: w.totals.sgst, igst: w.totals.igst,
        total: w.totals.total, late: w.late } };
  },
  approved: postNote,
  // Rejected, a note stays a draft, for its maker to throw away or send again.
};

/** GET /sales/credit-notes/:id (sales:read): the note, and where its approval stands. Approving posts it, so a note past
 * draft was approved; a draft's request is waiting or there's none. Here, beside the approval spec. */
export async function getCreditNoteById(ctx: Ctx, input: In<typeof getCreditNote>): Promise<Out<typeof getCreditNote>> {
  const note = await creditNoteShown(ctx, input);
  if (note.status !== 'draft') return { ...note, approval: 'approved' };
  const pending = (await awaitingApproval(ctx, creditNoteApprovalSpec, [note.id])).has(note.id);
  return { ...await draftShown(ctx, note), approval: pending ? 'pending' : 'none' };
}

/** A draft's figures as posting works them: its lines', their totals, and whether it's late; or the refusal posting
 * would give. The invoice is locked with `forUpdate`. */
async function worked(ctx: Ctx, note: { id: string; invoiceId: string | null; openingInvoiceId: string | null; kind: string; businessDate: string },
  permission: string, forUpdate = false) {
  try {
    const source = await sourceOf(ctx, note, permission, note.businessDate, forUpdate);
    const figures = await source.figures(note.kind as Kind, await draftedLines(ctx, note.id));
    return { figures, totals: totalsOf(figures), late: isLate(note.businessDate, source.lateFrom, ctx.settings.get(CREDIT_NOTE_TAX_DEADLINE)) };
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
}

type Shown = Awaited<ReturnType<typeof creditNoteShown>>;
/** A draft's amounts as posting would work them now, so its approver sees the money (e2e-playwright on #299: a pending
 * note answered 0.00); a posted note's are the ones it stored. While its invoice or lines refuse it, as posting then
 * would, the amounts stay blank and `amountsNote` says why. */
async function draftShown(ctx: Ctx, note: Shown): Promise<Shown> {
  const w = await worked(ctx, note, 'sales:read');
  if (w instanceof AppError) return { ...note, amountsNote: w.message };
  const t = w.totals;
  const byLine = new Map(w.figures.map((f) => [f.lineNo, f]));
  return { ...note, taxable: t.taxable, cgst: t.cgst, sgst: t.sgst, igst: t.igst, roundOff: t.roundOff, total: t.total, late: w.late,
    lines: note.lines.map((l) => {
      const f = byLine.get(l.lineNo);
      return f === undefined ? l : { ...l, taxable: f.taxable, gstRate: f.gstRate, gstRateSource: f.gstRateSource, cgst: f.cgst, sgst: f.sgst,
        igst: f.igst, lineTotal: f.lineTotal, cost: f.cost };
    }) };
}

/** POST /sales/credit-notes/:id/approval (credit_notes:write): asks someone holding credit_notes:approve to approve it. */
export async function askCreditNoteApproval(ctx: Ctx, { id }: In<typeof requestCreditNoteApproval>): Promise<Out<typeof requestCreditNoteApproval>> {
  const now = await noteOf(ctx, id, 'credit_notes:write', true);
  if (now.status !== 'draft') throw wrongStatus('credit note', now.status, 'sent for approval');
  // Still within what's left of its invoice: another note may have posted since it was drafted.
  await (await sourceOf(ctx, now, 'credit_notes:write', now.businessDate)).figures(now.kind as Kind, await draftedLines(ctx, id));
  return requestApproval(ctx, creditNoteApprovalSpec, id);
}

/** POST /sales/credit-notes/:id/cancel (credit_notes:cancel). The period, the note, then the stock engine's: goods back
 * go out again at the value they came back at, never as a new sale (RC-207); its entries are mirrored, dated the
 * cancellation's day. Refused while it's applied or refunded (the database's guard_applied_cancel, by name). */
export async function cancelCreditNoteNow(ctx: Ctx, { id, businessDate, reason }: In<typeof cancelCreditNote>): Promise<Out<typeof cancelCreditNote>> {
  await holdPeriod(ctx, businessDate);
  const note = await noteOf(ctx, id, 'credit_notes:cancel', true);
  if (note.status !== 'posted') throw wrongStatus('credit note', note.status, 'cancelled');
  checkDate(businessDate, today(), { date: note.businessDate, what: 'credit note' });
  if (note.locationId !== null) await reverseStock(ctx, { sourceTable: 'credit_notes', sourceId: id, businessDate });
  const [own] = await reverseEntriesOf(ctx, { source: { table: 'credit_notes', id }, businessDate, reason });
  if (own === undefined) throw new Error('a posted credit note has an entry to reverse');
  await salesTx(ctx).update(creditNotes).set({ status: 'cancelled', cancelledAt: new Date(), cancelledBy: principalId(ctx.principal),
    cancelReason: reason, cancelEntryId: own.id }).where(eq(creditNotes.id, id));
  await undoCommission(ctx, { creditNoteId: id }, businessDate);
  return {};
}

/** DELETE /sales/credit-notes/:id (credit_notes:write): a draft only. */
export async function dropCreditNote(ctx: Ctx, { id }: In<typeof deleteCreditNote>): Promise<Out<typeof deleteCreditNote>> {
  const now = await noteOf(ctx, id, 'credit_notes:write', true);
  if (now.status !== 'draft') throw wrongStatus('credit note', now.status);
  // A pending approval request goes with it, superseded (the architect on RAD-114, auditor-3's finding).
  await withdrawPending(ctx, creditNoteApprovalSpec, id);
  await salesTx(ctx).delete(creditNotes).where(eq(creditNotes.id, id));
  return {};
}
