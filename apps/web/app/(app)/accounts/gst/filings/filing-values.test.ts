import { askFilingUndo, filingUndoApproval, markGstFiling } from '@radcore/lib-accounts/contract';
import { expect, it } from 'vitest';
import { MARK_MESSAGES, markSchema, newFiling, UNDO_MESSAGES } from './filing-values.ts';

const filled = { ...newFiling('2026-10', '2026-11-20'), arn: 'AA2910260000001' };

it('sends 3B’s interest and late fee only when something was paid, blanks as 0, and never with GSTR-1', () => {
  const paid = { ...filled, interest: { igst: '', cgst: '12', sgst: '12', cess: '' } };
  expect(markSchema.parse({ ...paid, return: 'gstr3b' })).toMatchObject({ interest: { igst: '0', cgst: '12', sgst: '12', cess: '0' } });
  expect(markSchema.parse({ ...paid, return: 'gstr3b' })).not.toHaveProperty('lateFee');
  expect(markSchema.parse(paid)).not.toHaveProperty('interest');
});

it('words every refusal the routes declare', () => {
  expect(Object.keys(MARK_MESSAGES).toSorted()).toEqual([...(markGstFiling.errors ?? [])].toSorted());
  for (const code of [...(askFilingUndo.errors ?? []), ...(filingUndoApproval.decide.errors ?? [])]) {
    expect(UNDO_MESSAGES[code], code).toBeDefined();
  }
});
