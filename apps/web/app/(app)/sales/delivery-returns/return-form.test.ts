import { expect, it } from 'vitest';
import { returnIssues, returnLines, returnSchema } from './return-values.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const base = { deliveryId: id(1), locationId: id(2), businessDate: '2026-11-20', reason: 'Came back', notes: '' };
const line = (over: object) => ({ deliveryLineId: id(3), itemId: id(4), label: 'Helmet (H-1)', qty: '1', pick: { [id(5)]: '1' }, serials: [] as string[], conditions: [] as { serialNo: string; condition: string }[], ...over });

it('sends each batch the goods go back into with its quantity, "batch unknown" as a null batch, and leaves empty boxes out', () => {
  const out = returnSchema.parse({ ...base, lines: [line({ qty: '3', pick: { [id(5)]: '2', unknown: '1', [id(6)]: '' } })] });
  expect(out.lines[0]).toEqual({ deliveryLineId: id(3), qty: '3', batches: [{ batchId: id(5), qty: '2' }, { batchId: null, qty: '1' }], serials: [] });
  expect(out.notes).toBeNull();
});

it('refuses a line that names no batch, and a quantity that isn’t one', () => {
  const none = returnSchema.safeParse({ ...base, lines: [line({ pick: { [id(5)]: '' } })] });
  expect(none.success).toBe(false);
  // The refusal sits on the line's quantity box, which is always drawn: the form never shows a bare path.
  expect(!none.success && none.error.issues.some((i) => i.path.join('.') === 'lines.0.qty')).toBe(true);
  expect(returnSchema.safeParse({ ...base, lines: [line({ pick: { [id(5)]: 'one' } })] }).success).toBe(false);
});

it('leaves out a line with nothing typed, needs at least one filled, and offers no service charge', () => {
  const blank = line({ deliveryLineId: id(7), qty: '', pick: { [id(5)]: '' } });
  expect(returnSchema.parse({ ...base, lines: [blank, line({})] }).lines.map((l) => l.deliveryLineId)).toEqual([id(3)]);
  expect(returnSchema.safeParse({ ...base, lines: [blank] }).error?.issues[0]?.path.join('.')).toBe('lines.0.qty');
  // The server's first sent line is the form's second.
  expect(returnIssues([{ path: ['lines', 0, 'qty'], code: 'x', message: 'x' }], { ...base, lines: [blank, line({})] })[0]?.path).toEqual(['lines', 1, 'qty']);
  const source = { id: id(3), itemId: id(4), name: 'Helmet', sku: 'H-1', serials: [] as string[], qtyToInvoice: '1' };
  expect(returnLines({ lines: [{ ...source, stocked: false }, { ...source, id: id(8), stocked: true }] } as never).map((l) => l.deliveryLineId)).toEqual([id(8)]);
  // A line that left with serials holds the place to rejects before any is ticked.
  expect(returnLines({ lines: [{ ...source, stocked: true, serials: ['SN-1'] }, { ...source, stocked: true }, { ...source, stocked: true, serials: ['SN-2'], qtyToInvoice: '0' }] } as never)
    .map((l) => l.serialised)).toEqual([true, false, false]);
});

it('needs a delivery, a place and a line, and carries the serials coming back', () => {
  expect(returnSchema.safeParse({ ...base, deliveryId: '', lines: [line({})] }).success).toBe(false);
  expect(returnSchema.safeParse({ ...base, locationId: '', lines: [line({})] }).success).toBe(false);
  expect(returnSchema.safeParse({ ...base, lines: [] }).success).toBe(false);
  const back = (conditions: { serialNo: string; condition: string }[]) => returnSchema.safeParse({ ...base, lines: [line({ qty: '2', serials: ['SN-1', 'SN-2'], conditions })] });
  const said = [{ serialNo: 'SN-1', condition: 'used' }, { serialNo: 'SN-2', condition: 'damaged' }];
  expect(back(said).data?.lines[0]).toMatchObject({ serials: ['SN-1', 'SN-2'], conditions: said });
  // One left unchosen is refused on its own box (D-059).
  expect(back([said[0]!, { serialNo: 'SN-2', condition: '' }]).error?.issues[0]?.path.join('.')).toBe('lines.0.conditions.1.condition');
});

it('starts the only serial of a one-line return ticked, and none beside another line', () => {
  const source = { id: id(3), itemId: id(4), name: 'Scooter', sku: 'S-1', serials: ['SN-1'], qtyToInvoice: '1', stocked: true };
  expect(returnLines({ lines: [source] } as never)[0]).toMatchObject({ qty: '1', serials: ['SN-1'], conditions: [{ serialNo: 'SN-1', condition: '' }] });
  expect(returnLines({ lines: [source, { ...source, id: id(8) }] } as never).map((l) => l.serials)).toEqual([[], []]);
});
