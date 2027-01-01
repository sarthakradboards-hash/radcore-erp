import { expect, it } from 'vitest';
import { startTicked, countByBatch, deliverySchema, fillPick, pickAfter, unlistedKeys } from './delivery-values.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const base = { orderId: id(1), locationId: id(2), businessDate: '2026-11-20', notes: '' };
const line = (over: object) => ({ orderLineId: id(3), itemId: id(4), label: 'Helmet (H-1)', qty: '2', pick: { [id(5)]: '2' }, serials: [] as string[], ...over });

it('sends each batch with a quantity, "batch unknown" as a null batch, and leaves the empty boxes out', () => {
  const out = deliverySchema.parse({ ...base, lines: [line({ qty: '3', pick: { [id(5)]: '2', unknown: '1', [id(6)]: '' } })] });
  expect(out.lines[0]).toEqual({ orderLineId: id(3), qty: '3', batches: [{ batchId: id(5), qty: '2' }, { batchId: null, qty: '1' }], serials: [] });
  expect(out.notes).toBeNull();
});

it('refuses a line that names no batch, and a quantity that isn\'t one, on the line', () => {
  const none = deliverySchema.safeParse({ ...base, lines: [line({ pick: { [id(5)]: '' } })] });
  expect(none.success).toBe(false);
  // The refusal sits on the line's quantity box, which is always drawn (the pick boxes may not be): the form never shows a bare path.
  expect(!none.success && none.error.issues.some((i) => i.path.join('.') === 'lines.0.qty')).toBe(true);
  const bad = deliverySchema.safeParse({ ...base, lines: [line({ pick: { [id(5)]: 'two' } })] });
  expect(bad.success).toBe(false);
});

it('needs an order, a place and at least one line', () => {
  expect(deliverySchema.safeParse({ ...base, orderId: '', lines: [line({})] }).success).toBe(false);
  expect(deliverySchema.safeParse({ ...base, locationId: '', lines: [line({})] }).success).toBe(false);
  expect(deliverySchema.safeParse({ ...base, lines: [] }).success).toBe(false);
});

it('carries the serials picked', () => {
  const out = deliverySchema.parse({ ...base, lines: [line({ qty: '2', serials: ['SN-1', 'SN-2'] })] });
  expect(out.lines[0]?.serials).toEqual(['SN-1', 'SN-2']);
  // One unit ticked for two pieces is said on the quantity, before it is saved.
  const short = deliverySchema.safeParse({ ...base, lines: [line({ qty: '2', serials: ['SN-1'] })] });
  expect(short.error?.issues.map((i) => i.path.join('.'))).toEqual(['lines.0.qty']);
});

it('finds the batch quantities a line still holds that the place doesn’t list, so each gets a box to clear (auditor-3 on #291)', () => {
  // A draft edited after a batch ran out, or a place changed: the old keys stay in the form and would be sent.
  expect(unlistedKeys({ [id(5)]: '2', [id(6)]: '1', unknown: '' }, [id(5)])).toEqual([id(6)]);
  expect(unlistedKeys({ [id(5)]: '2' }, [id(5)])).toEqual([]);
  expect(unlistedKeys({}, [id(5)])).toEqual([]);
});

it('counts the ticked units by their batch, a unit of no known batch under "unknown"', () => {
  expect(countByBatch([id(5), id(5), null, id(6)])).toEqual({ [id(5)]: '2', unknown: '1', [id(6)]: '1' });
});

it('empties the boxes a new tick no longer fills, so none shows an old number', () => {
  expect(pickAfter({ [id(5)]: '2', [id(6)]: '1' }, { [id(6)]: '1' })).toEqual({ [id(5)]: '', [id(6)]: '1' });
  expect(pickAfter({ [id(5)]: '2' }, {})).toEqual({ [id(5)]: '' });
});

it('fills the oldest batches first, leaves what the person wrote, and refills only its own', () => {
  const stock = [{ key: 'old', qty: '3.000' }, { key: 'new', qty: '10.000' }];
  const first = fillPick(stock, '5', {}, {});
  expect(first.pick).toEqual({ old: '3', new: '2' });
  // A new quantity: its own boxes are done again.
  const second = fillPick(stock, '2', first.pick, first.filled);
  expect(second.pick).toEqual({ old: '2', new: '' });
  // The person empties the old batch and writes in the new: both stay, and a new quantity changes neither.
  const theirs = fillPick(stock, '6', { old: '', new: '4' }, second.filled);
  expect(theirs.pick).toEqual({ old: '', new: '4' });
  expect(fillPick(stock, '7', theirs.pick, theirs.filled).pick).toEqual({ old: '', new: '4' });
  // Another place, its boxes emptied and nothing held as ours: filled afresh, as far as there is.
  expect(fillPick([{ key: 'old', qty: '1.000' }], '4', { old: '', new: '' }, {}).pick).toEqual({ old: '1', new: '' });
});

it('starts only booked units of one condition ticked', () => {
  const unit = (serialNo: string, condition: string, heldForThis = true) => ({ serialNo, condition, heldForThis });
  const units = [unit('A', 'good', false), unit('B', 'used'), unit('C', 'good'), unit('D', 'used')];
  expect(startTicked(units, new Set(), 3).map((u) => u.serialNo)).toEqual(['B', 'D']);
  expect(startTicked(units, new Set(['B']), 3).map((u) => u.serialNo)).toEqual(['C']);
});
