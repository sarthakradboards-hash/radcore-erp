// What a credit note's form holds and how it goes to the contract (RAD-125): a value credit (the taxable value credited on each
// invoice line it names) or goods back (a quantity, the batches they come back into and, for a serialised item, the serials, to
// a place), and an optional counter refund. The batches and units on offer are the invoice line's own (`goods`): the batches its
// goods left in and its units still out, each with the batch it left in.
import type { getOpeningDocument } from '@radcore/lib-accounts/contract';
import { asWritten, dec, formatMoney, indiaDate, moneyString, quantityString, sum, type Issue } from '@radcore/lib-common';
import { createCreditNote, type getInvoice } from '@radcore/lib-sales/contract';
import { z } from 'zod';
import { t } from '../../../../lib/i18n/index.ts';
import { conditionsOf, saidOf, saidShape } from '../delivery-returns/condition-values.ts';

const shape = createCreditNote.input.shape;
const lineShape = shape.lines.element.shape;
const amountBox = z.string().trim().refine((v) => v === '' || moneyString().safeParse(v).success, t('sales.credit.err.amount'));
const qtyBox = z.string().trim().refine((v) => v === '' || quantityString().safeParse(v).success, t('sales.credit.err.qty'));

/** The key a batch's quantity box has in the form: the batch's id, or "unknown" for goods whose batch wasn't known. */
export const batchKey = (batchId: string | null) => batchId ?? 'unknown';

// A line as the form holds it: the invoice line, its item's label and what it was invoiced at (to show), and what is credited: a
// taxable value (value credit), or a quantity with how many go back into each batch (by batchKey) and the serials (goods back).
const line = z.object({
  invoiceLineId: lineShape.invoiceLineId.unwrap(), itemId: z.string(), label: z.string(), invoiced: z.string(), taxable: amountBox,
  qty: qtyBox, pick: z.record(z.string(), qtyBox), serials: z.array(z.string()), conditions: saidShape,
});

const fields = z.object({
  // Empty only while there are no lines, which the `lines` check says: one message, on the invoice chooser.
  invoiceId: z.union([z.literal(''), shape.invoiceId.unwrap()]),
  // Nothing chosen at first, so a physical return isn't credited by value unnoticed (D-039).
  // The message is here too: a radio group left with nothing chosen holds null, which the refine below never sees.
  kind: z.enum(['', 'value', 'goods'], t('sales.credit.err.kind')),
  businessDate: shape.businessDate,
  reason: shape.reason,
  locationId: z.string(),
  // Nested like the contract's, so the server's refusals at refund.amount and refund.accountId land on these boxes.
  refund: z.object({ amount: amountBox, accountId: z.string() }),
  lines: z.array(line).min(1, t('sales.credit.form.lines.none')).max(200, t('sales.lines.max')),
});

/** The counter refund: both its amount and its account, or neither. */
function refundOf({ refund }: z.output<typeof fields>, ctx: z.RefinementCtx) {
  const named = [refund.amount !== '', refund.accountId !== ''];
  if (named[0] !== named[1]) ctx.addIssue({ code: 'custom', message: t('sales.credit.err.refund'), path: ['refund', named[0] ? 'accountId' : 'amount'] });
  return named[0] && named[1] ? { amount: moneyString().parse(refund.amount), accountId: refund.accountId } : null;
}

// Judged on the box itself, so it is starred as required and said with the other boxes on the first save.
const chosen = fields.extend({ kind: fields.shape.kind.refine((k) => k !== '', t('sales.credit.err.kind')) });

// "Nothing to credit" is said on the first line's box: no box is named `lines`, and the form focuses the one with the error.
export const creditSchema = chosen.transform((v, ctx) => {
  if (v.invoiceId === '') ctx.addIssue({ code: 'custom', message: t('sales.credit.form.lines.none'), path: ['lines'] });
  const refund = refundOf(v, ctx);
  if (v.kind === 'value') {
    const lines = v.lines.filter((l) => l.taxable !== '').map((l) => ({ invoiceLineId: l.invoiceLineId, taxable: moneyString().parse(l.taxable) }));
    if (lines.length === 0) ctx.addIssue({ code: 'custom', message: t('sales.credit.err.nothing'), path: ['lines', 0, 'taxable'] });
    return { invoiceId: v.invoiceId, kind: 'value' as const, businessDate: v.businessDate, locationId: null, reason: v.reason, refund, lines };
  }
  if (v.locationId === '') ctx.addIssue({ code: 'custom', message: t('sales.credit.err.place'), path: ['locationId'] });
  const lines = v.lines.flatMap((l, i) => {
    if (l.qty === '') return [];
    const batches = Object.entries(l.pick).filter(([, qty]) => qty !== '')
      .map(([key, qty]) => ({ batchId: key === 'unknown' ? null : key, qty: quantityString().parse(qty) }));
    // On the quantity box, a field that is always drawn: `pick` itself has no box.
    if (batches.length === 0) ctx.addIssue({ code: 'custom', message: t('sales.credit.err.pick'), path: ['lines', i, 'qty'] });
    // The batches must add up to the quantity, as the hint says; the server checks again, but only at approval.
    else if (!sum(batches.map((b) => b.qty)).eq(l.qty)) ctx.addIssue({ code: 'custom', message: t('sales.credit.err.batches_mismatch'), path: ['lines', i, 'qty'] });
    return [{ invoiceLineId: l.invoiceLineId, qty: quantityString().parse(l.qty), batches,
      ...(l.serials.length === 0 ? {} : { serials: l.serials, conditions: conditionsOf(l.conditions, ctx, ['lines', i, 'conditions']) }) }];
  });
  if (lines.length === 0) ctx.addIssue({ code: 'custom', message: t('sales.credit.err.nothing.goods'), path: ['lines', 0, 'qty'] });
  return { invoiceId: v.invoiceId, kind: 'goods' as const, businessDate: v.businessDate, locationId: v.locationId === '' ? null : v.locationId,
    reason: v.reason, refund, lines };
});

/** A credit note against an opening invoice from Vyapar (RAD-166): value only, an item picked on each credited line. The
 * form holds the opening invoice's id as `invoiceId` and each of its lines' ids as `invoiceLineId`. */
export const openingCreditSchema = fields.transform((v, ctx) => {
  const refund = refundOf(v, ctx);
  const lines = v.lines.flatMap((l, i) => {
    if (l.taxable === '') return [];
    if (l.itemId === '') ctx.addIssue({ code: 'custom', message: t('sales.credit.err.item'), path: ['lines', i, 'itemId'] });
    return [{ openingInvoiceLineId: l.invoiceLineId, itemId: l.itemId, taxable: moneyString().parse(l.taxable) }];
  });
  if (lines.length === 0) ctx.addIssue({ code: 'custom', message: t('sales.credit.err.nothing'), path: ['lines', 0, 'taxable'] });
  return { openingInvoiceId: v.invoiceId, kind: 'value' as const, businessDate: v.businessDate, locationId: null, reason: v.reason, refund, lines };
});

/** A refusal counts only the lines that were sent (those with a value, or a quantity for goods back): the nth of those is
 * put back on its line in the form. */
export function lineIssues(issues: readonly Issue[], { kind, lines }: CreditInput): Issue[] {
  const sent = lines.flatMap((l, i) => ((kind === 'goods' ? l.qty : l.taxable).trim() === '' ? [] : [i]));
  return issues.map((issue) => {
    const [head, n, ...rest] = issue.path;
    const at = head === 'lines' && typeof n === 'number' ? sent[n] : undefined;
    return at === undefined ? issue : { ...issue, path: ['lines', at, ...rest] };
  });
}

export type CreditInput = z.input<typeof creditSchema>;
export type CreditValues = z.output<typeof creditSchema> | z.output<typeof openingCreditSchema>;
export type CreditLineInput = CreditInput['lines'][number];

/** An invoice's lines as the form starts them: nothing credited or coming back yet. */
export const creditLines = (invoice: z.output<typeof getInvoice.output>): CreditLineInput[] => invoice.lines.map((l) => ({
  invoiceLineId: l.id, itemId: l.itemId, label: `${l.name} (${l.sku})`, invoiced: l.taxable ?? '', taxable: '', qty: '', pick: {}, serials: [], conditions: [],
}));

/** A paid invoice returned (D-037): every unit still out and every batch coming back. The refund is left empty: the form
 * suggests `wholeRefund` once the person names the account, so an untouched refund never refuses the save.
 * shortcut: batches are as delivered, so after an earlier part return the server refuses until the person lowers them. */
export function returnAll(invoice: z.output<typeof getInvoice.output>): CreditInput {
  const lines = creditLines(invoice).map((line, i) => {
    const { batches, units } = invoice.lines[i]!.goods;
    const back = units.length === 0 ? batches.map((b) => [batchKey(b.batchId), dec(b.qty)] as const)
      : batches.map((b) => [batchKey(b.batchId), dec(String(units.filter((u) => u.batchId === b.batchId).length))] as const);
    const held = back.filter(([, qty]) => qty.gt(0));
    return { ...line, qty: held.length === 0 ? '' : sum(held.map(([, qty]) => qty.toString())).toString(),
      pick: Object.fromEntries(held.map(([key, qty]) => [key, qty.toString()])), serials: units.map((u) => u.serialNo),
      conditions: saidOf(units.map((u) => u.serialNo)) };
  });
  return { ...NEW_CREDIT, kind: 'goods', invoiceId: invoice.id, lines };
}

/** The invoice's total, only when the return is the whole of it and nothing is `credited` yet; else the person says what to refund. */
export function wholeRefund(invoice: z.output<typeof getInvoice.output>, credited: boolean): string {
  const { lines } = returnAll(invoice);
  const whole = !credited && lines.every((line, i) => line.qty !== '' && dec(line.qty).eq(invoice.lines[i]!.qty));
  return whole ? invoice.total : '';
}

type OpeningDocument = z.output<typeof getOpeningDocument.output>;

/** The lines of an opening invoice that still have something left to credit: none for any other document. */
export const openingLeft = (d: OpeningDocument) => d.lines.flatMap((l) => (d.type === 'invoice' && l.left !== null && dec(l.left.taxable).gt(0)
  ? [{ id: l.id, gstRate: l.gstRate, ...l.left }] : []));

/** Those lines as the form starts them: no item picked and nothing credited yet. */
export const openingLines = (d: OpeningDocument): CreditLineInput[] => openingLeft(d).map((l) => ({
  invoiceLineId: l.id, itemId: '', label: t('sales.credit.opening.line', { rate: asWritten(l.gstRate), taxable: formatMoney(l.taxable), tax: formatMoney(l.tax) }),
  invoiced: '', taxable: '', qty: '', pick: {}, serials: [], conditions: [],
}));

/** What a new credit note starts from: today, nothing chosen. */
export const NEW_CREDIT: CreditInput = { invoiceId: '', kind: '', businessDate: indiaDate(new Date()), reason: '', locationId: '',
  refund: { amount: '', accountId: '' }, lines: [] };
