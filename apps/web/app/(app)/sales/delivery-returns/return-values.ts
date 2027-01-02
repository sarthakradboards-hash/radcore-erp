// What a delivery return's form holds and how it goes to the contract (RAD-125): the schema, its types, and what a new return
// starts from. A return line names the batches the goods go back into (the ones they left with) with a quantity for each, and
// for a serialised item the serials coming back.
import { dec, indiaDate, quantityString, type Issue } from '@radcore/lib-common';
import { createDeliveryReturn, type getDelivery } from '@radcore/lib-sales/contract';
import { z } from 'zod';
import { t } from '../../../../lib/i18n/index.ts';
import { conditionsOf, saidOf, saidShape } from './condition-values.ts';

const shape = createDeliveryReturn.input.shape;
const lineShape = shape.lines.element.shape;
/** An empty box means none: the contract takes null, not an empty string. */
const emptyIsNull = <T extends z.ZodType<unknown, string | null>>(inner: T) => z.string().trim().transform((s) => (s === '' ? null : s)).pipe(inner);
const qtyBox = z.string().trim().refine((v) => v === '' || quantityString().safeParse(v).success, t('sales.return.err.qty'));

/** The key a batch's quantity box has in the form: the batch's id, or "unknown" for goods whose batch wasn't known. */
export const batchKey = (batchId: string | null) => batchId ?? 'unknown';

/** A line with nothing typed or ticked means none of it comes back: it isn't sent. */
const empty = (l: { qty: string; pick: Record<string, string | undefined>; serials: readonly string[] }) =>
  l.qty.trim() === '' && l.serials.length === 0 && Object.values(l.pick).every((qty) => (qty ?? '').trim() === '');

// A line as the form holds it: the delivery line it takes back, its item and its name and SKU as a label, a quantity, how many go back into each
// batch (by batchKey) and the serials coming back. It goes to the contract as batches with their quantities.
const line = z.object({
  deliveryLineId: lineShape.deliveryLineId, itemId: z.string(), label: z.string(), qty: qtyBox, pick: z.record(z.string(), qtyBox), serials: z.array(z.string()), conditions: saidShape,
  // It left with serials: the place is a rejects one from the start, not only once one is ticked.
  serialised: z.boolean().optional(),
}).transform((l, ctx) => {
  if (empty(l)) return null;
  const batches = Object.entries(l.pick).filter(([, qty]) => qty !== '').map(([key, qty]) => ({ batchId: key === 'unknown' ? null : key, qty }));
  if (batches.length === 0 || l.qty === '') {
    // On the quantity box, a field that is always drawn: `pick` itself has no box, so the form would show it as a bare path.
    ctx.addIssue({ code: 'custom', message: t(l.qty === '' ? 'sales.return.err.qty' : 'sales.return.err.pick'), path: ['qty'] });
    return z.NEVER;
  }
  const conditions = conditionsOf(l.conditions, ctx, ['conditions']);
  return { deliveryLineId: l.deliveryLineId, qty: quantityString().parse(l.qty), batches, serials: l.serials, ...(conditions.length === 0 ? {} : { conditions }) };
});
export const returnSchema = z.object({
  deliveryId: z.string().min(1, t('sales.return.form.delivery.none')).pipe(shape.deliveryId),
  locationId: z.string().min(1, t('sales.return.form.place.none')).pipe(shape.locationId),
  businessDate: shape.businessDate,
  reason: shape.reason,
  notes: emptyIsNull(shape.notes),
  lines: z.array(line).min(1, t('sales.return.form.lines.none')).max(200, t('sales.lines.max')),
}).transform((v, ctx) => {
  const lines = v.lines.flatMap((l) => (l === null ? [] : [l]));
  // On the first line's quantity: no box is named `lines`, and the form focuses the one with the error.
  if (lines.length === 0) ctx.addIssue({ code: 'custom', message: t('sales.return.err.nothing'), path: ['lines', 0, 'qty'] });
  return { ...v, lines };
});
export type ReturnInput = z.input<typeof returnSchema>;
export type ReturnValues = z.output<typeof returnSchema>;
export type ReturnLineInput = ReturnInput['lines'][number];

/** The server's refusals name only the lines that were sent: the nth of those is put back on its line in the form. */
export function returnIssues(issues: readonly Issue[], { lines }: ReturnInput): Issue[] {
  const sent = lines.flatMap((l, i) => (empty(l) ? [] : [i]));
  return issues.map((issue) => {
    const [head, n, ...rest] = issue.path;
    const at = head === 'lines' && typeof n === 'number' ? sent[n] : undefined;
    return at === undefined ? issue : { ...issue, path: ['lines', at, ...rest] };
  });
}

/** A delivery's goods as the form starts them: nothing coming back yet, and no service charges. */
export const returnLines = (delivery: z.output<typeof getDelivery.output>): ReturnLineInput[] => delivery.lines.filter((l) => l.stocked).map((l, _, all) => {
  const serialised = l.serials.length > 0 && dec(l.qtyToInvoice).gt(0);
  // One line with one serial leaves nothing to choose, so it starts ticked; beside other lines it may not be coming back.
  const serials = all.length === 1 && serialised && l.serials.length === 1 ? [...l.serials] : [];
  return { deliveryLineId: l.id, itemId: l.itemId, label: `${l.name} (${l.sku})`, qty: serials.length === 0 ? '' : '1', pick: {}, serials, conditions: saidOf(serials), serialised };
});

/** What a new return starts from: today, nothing chosen. */
export const NEW_RETURN: ReturnInput = { deliveryId: '', locationId: '', businessDate: indiaDate(new Date()), reason: '', notes: '', lines: [] };
