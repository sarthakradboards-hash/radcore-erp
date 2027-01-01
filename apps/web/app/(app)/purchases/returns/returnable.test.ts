import { expect, it } from 'vitest';
import { returnable } from './returnable.ts';

const unit = (serialNo: string, rejected = false) => ({ serialNo, chassisNo: null, batchNo: 'B1', rejected });
const line = (serials: ReturnType<typeof unit>[], rejected: string) =>
  ({ itemId: '1', serials, batches: [{ batchId: '9', batchNo: 'B1', accepted: '2', rejected }] }) as never;

it('offers an accepted unit that is now in the rejects place (RAD-278)', () => {
  const l = line([unit('A'), unit('B')], '0');
  expect(returnable(l, null)).toBeNull();
  expect(returnable(l, [])).toBeNull();
  expect(returnable(l, [{ itemId: '2', serialNo: 'A' }])).toBeNull();
  expect(returnable(l, [{ itemId: '1', serialNo: 'A' }])).toEqual({ serials: ['A'], held: true, qty: '1', batches: [{ batchId: '9', batchNo: 'B1', qty: '1' }] });
});

it('does not offer again a rejected unit already sent back, only its neighbour the customer returned', () => {
  const l = line([unit('A', true), unit('B')], '1');
  expect(returnable(l, [{ itemId: '1', serialNo: 'B' }])).toMatchObject({ serials: ['B'], held: true, qty: '1' });
});

it('still offers what was rejected on arrival, serialised or not', () => {
  expect(returnable(line([unit('A', true), unit('B')], '1'), null)).toMatchObject({ serials: ['A'], held: false, qty: '1' });
  expect(returnable(line([], '1.5'), null)).toMatchObject({ serials: [], held: false, qty: '1.5' });
});
