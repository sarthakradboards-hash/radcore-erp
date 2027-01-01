// What a delivery's form holds and how it goes to the contract (RAD-125): the schema, its types, and what a new delivery starts
// from. Apart from the form so the stock picker can read the types without importing the form that imports it.
import { dec, indiaDate, quantityString } from '@radcore/lib-common';
import { createDelivery } from '@radcore/lib-sales/contract';
import { z } from 'zod';
import { t } from '../../../../lib/i18n/index.ts';
import { asWritten } from '../../admin/decimal.ts';

const shape = createDelivery.input.shape;
const lineShape = shape.lines.element.shape;
/** An empty box means none: the contract takes null, not an empty string. */
const emptyIsNull = <T extends z.ZodType<unknown, string | null>>(inner: T) => z.string().trim().transform((s) => (s === '' ? null : s)).pipe(inner);
const qtyBox = z.string().trim().refine((v) => v === '' || quantityString().safeParse(v).success, t('sales.delivery.err.qty'));

/** The booked units that start ticked (D-020): at most `want`, none another line has, and all of one condition, as a
 * line is delivered in one (mixed_condition). */
export const startTicked = <U extends { serialNo: string; condition: string; heldForThis: boolean }>(units: readonly U[], taken: ReadonlySet<string>, want: number): U[] => {
  const held = units.filter((u) => u.heldForThis && !taken.has(u.serialNo));
  return held.filter((u) => u.condition === held[0]!.condition).slice(0, want);
};

// A line as the form holds it: the item (to read stock) and its name and SKU as a label, a quantity, how many come from each batch (by the
// key stock-pick.tsx gives each), and the serials picked. It goes to the contract as batches with their quantities.
const line = z.object({
  orderLineId: lineShape.orderLineId, itemId: z.string(), label: z.string(), qty: lineShape.qty, pick: z.record(z.string(), qtyBox), serials: z.array(z.string()),
}).transform((l, ctx) => {
  const batches = Object.entries(l.pick).filter(([, qty]) => qty !== '').map(([key, qty]) => ({ batchId: key === 'unknown' ? null : key, qty }));
  if (batches.length === 0) {
    // On the quantity box, a field that is always drawn: `pick` itself has no box, so the form would show it as a bare path.
    ctx.addIssue({ code: 'custom', message: t('sales.delivery.err.pick'), path: ['qty'] });
    return z.NEVER;
  }
  // Units ticked for fewer pieces than asked save, and are refused only at Validate, with no batch box to put right (D-020).
  if (l.serials.length > 0 && !dec(l.qty).eq(String(l.serials.length))) {
    ctx.addIssue({ code: 'custom', message: t('sales.delivery.err.serials'), path: ['qty'] });
    return z.NEVER;
  }
  return { orderLineId: l.orderLineId, qty: l.qty, batches, serials: l.serials };
});
export const deliverySchema = z.object({
  orderId: z.string().min(1, t('sales.delivery.form.order.none')).pipe(shape.orderId),
  locationId: z.string().min(1, t('sales.delivery.form.place.none')).pipe(shape.locationId),
  businessDate: shape.businessDate,
  notes: emptyIsNull(shape.notes),
  lines: z.array(line).min(1, t('sales.delivery.form.lines.none')).max(200, t('sales.lines.max')),
});
export type DeliveryInput = z.input<typeof deliverySchema>;
export type DeliveryValues = z.output<typeof deliverySchema>;
export type LineInput = DeliveryInput['lines'][number];

/** An order's lines still to deliver, as the form starts them: what is left is only a suggestion, and the server holds the limit. */
export const linesLeft = (lines: readonly { id: string; itemId: string; name: string; sku: string; qty: string; delivered: string }[]): LineInput[] =>
  lines.filter((l) => dec(l.qty).gt(l.delivered)).map((l) => ({
    orderLineId: l.id, itemId: l.itemId, label: `${l.name} (${l.sku})`, qty: asWritten(dec(l.qty).minus(l.delivered).toString()), pick: {}, serials: [],
  }));

/** What a new delivery starts from: today, nothing chosen. */
export const NEW_DELIVERY: DeliveryInput = { orderId: '', locationId: '', businessDate: indiaDate(new Date()), notes: '', lines: [] };

/** The batch keys a line still holds a quantity for that the place's stock doesn't list: a batch now out of stock on an edit,
 * or the old place's after the place was changed. The form sends every key it holds, so each gets a box to clear (RAD-125). */
export const unlistedKeys = (pick: Readonly<Record<string, string>>, listed: readonly string[]): string[] =>
  Object.entries(pick).filter(([key, qty]) => qty.trim() !== '' && !listed.includes(key)).map(([key]) => key);

/** How many of the ticked units come from each batch, as the batch boxes' values; a unit of no known batch counts under "unknown". */
export const countByBatch = (batchIds: readonly (string | null)[]): Record<string, string> => {
  const counts: Record<string, number> = {};
  for (const b of batchIds) counts[b ?? 'unknown'] = (counts[b ?? 'unknown'] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).map(([k, n]) => [k, String(n)]));
};

/** The pick after ticking: the new counts, and every box that held a quantity before emptied (setValue on an object leaves the
 * boxes missing from it showing their old number; an empty box is left out of what is sent). */
export const pickAfter = (current: Readonly<Record<string, string>>, counts: Readonly<Record<string, string>>): Record<string, string> =>
  ({ ...Object.fromEntries(Object.keys(current).map((k) => [k, ''])), ...counts });

/** `want` taken from the batches in the order given (the server's: oldest first), as far as they go. */
export const takeFrom = (batches: readonly { key: string; qty: string }[], want: string): Record<string, string> => {
  let rest = dec(quantityString().safeParse(want.trim()).success ? want.trim() : '0');
  const taken: Record<string, string> = {};
  for (const b of batches) {
    if (rest.lte(0)) break;
    if (dec(b.qty).lte(0)) continue;
    const n = rest.lt(b.qty) ? rest : dec(b.qty);
    taken[b.key] = asWritten(n.toString());
    rest = rest.minus(n);
  }
  return taken;
};

/**
 * The batch boxes filled for a line, keeping what the person wrote (RAD-277): a box that differs from what was last filled
 * (`filled`) is theirs, emptied ones too, and only the rest of the quantity is spread over the other batches.
 */
export function fillPick(batches: readonly { key: string; qty: string }[], want: string, current: Readonly<Record<string, string>>,
  filled: Readonly<Record<string, string>>) {
  const theirs = Object.keys({ ...filled, ...current }).filter((k) => (current[k] ?? '') !== (filled[k] ?? ''));
  const typed = theirs.map((k) => current[k]?.trim() ?? '').filter((q) => quantityString().safeParse(q).success);
  const left = typed.reduce((rest, q) => rest.minus(q), dec(quantityString().safeParse(want.trim()).success ? want.trim() : '0'));
  const next = takeFrom(batches.filter((b) => !theirs.includes(b.key)), left.gt(0) ? left.toString() : '0');
  const pick = { ...current };
  for (const k of Object.keys({ ...current, ...next })) if (!theirs.includes(k)) pick[k] = next[k] ?? '';
  const kept = Object.fromEntries(theirs.flatMap((k) => (filled[k] === undefined ? [] : [[k, filled[k]]])));
  return { pick, filled: { ...kept, ...next } };
}
