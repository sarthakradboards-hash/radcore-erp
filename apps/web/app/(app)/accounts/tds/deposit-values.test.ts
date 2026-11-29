import { recordTdsDeposit } from '@radcore/lib-accounts/contract';
import { expect, it } from 'vitest';
import { DEPOSIT_MESSAGES, deductionLabel, depositSchema, newDeposit, sourceOf, stateOf, tickedTotal } from './deposit-values.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const filled = { ...newDeposit(), challanNumber: '00123', bsrCode: '0510308', accountId: id(1), deductionIds: [id(2)] };
const paths = (v: unknown) => depositSchema.safeParse(v).error?.issues.map((i) => i.path.join('.')) ?? [];

it('words every refusal a deposit declares', () => {
  expect(recordTdsDeposit.errors.filter((c) => DEPOSIT_MESSAGES[c] === undefined)).toEqual([]);
});

it('adds up only what’s ticked, exactly', () => {
  const list = [{ id: id(1), amount: '0.10' as never }, { id: id(2), amount: '0.20' as never }, { id: id(3), amount: '5.00' as never }];
  expect(tickedTotal(list, [id(1), id(2)])).toBe('0.30');
  expect(tickedTotal(list, [])).toBe('0.00');
});

it('asks for a challan, a 7-digit BSR code, an account and at least one deduction', () => {
  expect(depositSchema.parse(filled)).toMatchObject({ challanNumber: '00123', bsrCode: '0510308' });
  expect(paths({ ...filled, challanNumber: '', bsrCode: '12', accountId: '', deductionIds: [] }).sort())
    .toEqual(['accountId', 'bsrCode', 'challanNumber', 'deductionIds']);
});

it('names a deduction’s document and state without guessing', () => {
  expect(sourceOf('purchase_bills')?.path).toBe('/purchases/bills');
  expect(sourceOf('toString')).toBeNull();
  expect(stateOf({ deposited: true, amount: '5.00' as never })).toBe('deposited');
  expect(stateOf({ deposited: false, amount: '-5.00' as never })).toBe('reversal');
  expect(stateOf({ deposited: false, amount: '5.00' as never })).toBe('not');
});

it('numbers each deduction, so two alike have their own names (e2e-2 on #494)', () => {
  const d = { businessDate: '2026-11-29', partyName: 'Shree Transport', amount: '10.00' as never };
  expect(deductionLabel(1, d, '194A')).toMatch(/^1\. .*Shree Transport, 194A: /);
  expect(deductionLabel(2, d, '194A')).not.toBe(deductionLabel(1, d, '194A'));
});
