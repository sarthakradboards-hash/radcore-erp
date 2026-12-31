// RAD-278 D-081: goods found go out to the server with the batch they're in, or their approval is refused.
import { describe, expect, it } from 'vitest';
import { adjustmentSchema, newAdjustment } from './adjustment-form.tsx';

const id = '018f0000-0000-7000-8000-000000000001';
const found = (over: object) => ({ ...newAdjustment(), locationId: id, reason: 'Found behind the counter',
  lines: [{ ...newAdjustment().lines[0], itemId: id, direction: 'in', qty: '80', ...over }] });

describe('the adjustment form, goods found', () => {
  it('sends the batch chosen, with the quantity', () => {
    expect(adjustmentSchema.parse(found({ batchId: id })).lines[0]?.batches).toEqual([{ batchId: id, qty: '80' }]);
  });
  it('asks for a batch when no serials are typed, and none for serialised units', () => {
    expect(adjustmentSchema.safeParse(found({ batchId: '' })).success).toBe(false);
    expect(adjustmentSchema.parse(found({ qty: '1', unitsText: 'SN1', condition: 'new' })).lines[0]?.batches).toEqual([]);
  });
});
