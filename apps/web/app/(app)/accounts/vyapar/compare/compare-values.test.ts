import { compareDayContract, DAY_STATUSES, DOCUMENT_ISSUES, FIGURES, RECONCILIATION_FILES } from '@radcore/lib-accounts/contract';
import { expect, it } from 'vitest';
import { amountText, fileName, figureText, formSchema, issueText, MESSAGES, statusText } from './compare-values.ts';

it('words every figure, issue, status, file and refusal the contract has', () => {
  for (const text of [...FIGURES.map(figureText), ...DOCUMENT_ISSUES.map(issueText), ...DAY_STATUSES.map(statusText), ...RECONCILIATION_FILES.map(fileName),
    ...(compareDayContract.errors ?? []).map((c) => MESSAGES[c])]) expect(text).toMatch(/^[^.]*[A-Za-z]/);
  expect(figureText('sales.cgst')).toBe('Sales: CGST');
  expect(figureText('document.receipts')).toBe('Receipts, one document');
});

it('asks for the day and each of the six files', () => {
  const issues = formSchema.safeParse({ date: '', files: Object.fromEntries(RECONCILIATION_FILES.map((k) => [k, ''])) }).error?.issues ?? [];
  expect(issues.map((i) => i.path.join('.'))).toEqual(['date', ...RECONCILIATION_FILES.map((k) => `files.${k}`)]);
});

it('says on the Day box that a day hasn’t come yet', () => {
  const issues = formSchema.safeParse({ date: '2999-01-01', files: Object.fromEntries(RECONCILIATION_FILES.map((k) => [k, 'x'])) }).error?.issues ?? [];
  expect(issues.map((i) => i.path.join('.'))).toEqual(['date']);
});

it('writes quantities and counts as written, money as money, and leaves a hidden value hidden', () => {
  expect(amountText('stock.qty', '2.5')).toBe('2.5');
  expect(amountText('sales.count', '3')).toBe('3');
  expect(amountText('round_off', '0.4')).toContain('0.40');
  expect(amountText('receipts', '-0.004')).toBe('-₹0.004');
  expect(amountText('stock.value', { masked: '••••••' })).toEqual({ masked: '••••••' });
});
