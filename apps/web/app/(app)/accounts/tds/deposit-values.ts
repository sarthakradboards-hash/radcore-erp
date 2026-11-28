// A TDS deposit's form and wording (RAD-168 on RAD-158's routes, ADR-009 §4, F18): a challan, its number and the bank's
// BSR code, paid on its date from a bank account, paying each deduction it names in full. The server posts it and judges
// every deduction; the screen only adds up what's ticked, to compare with the challan, and words the refusals.
import { formatDate, formatMoney, indiaDate, sum } from '@radcore/lib-common';
import { recordTdsDeposit, type listTdsDeductions } from '@radcore/lib-accounts/contract';
import { z } from 'zod';
import { t } from '../../../../lib/i18n/index.ts';

export type Deduction = z.output<typeof listTdsDeductions.output>['items'][number];

const CODES = ['date_in_future', 'month_filed', 'unknown_account', 'account_inactive', 'not_money_account', 'not_bank_account', 'unknown_deduction',
  'deduction_reversed', 'nothing_to_deposit', 'already_deposited', 'series_full', 'period_locked', 'year_not_open'] as const;
/** The deposit's refusals in the screen's words, for Form's `messages`. */
export const DEPOSIT_MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, t(`books.tdsDeposit.err.${c}`)]));

const shape = recordTdsDeposit.input.shape;
const required = (message: string) => z.string().trim().min(1, message);
export const depositSchema = z.object({
  businessDate: required(t('books.tdsDeposit.err.noDate')).pipe(shape.businessDate),
  challanNumber: required(t('books.tdsDeposit.err.noChallan')).pipe(shape.challanNumber),
  bsrCode: z.string().trim().regex(/^[0-9]{7}$/, t('books.tdsDeposit.err.bsr')),
  accountId: required(t('books.tdsDeposit.err.noAccount')).pipe(shape.accountId),
  deductionIds: z.array(z.string()).min(1, t('books.tdsDeposit.err.noDeduction')).max(500, t('books.tdsDeposit.err.many')),
});
export type DepositInput = z.input<typeof depositSchema>;
export const newDeposit = (): DepositInput => ({ businessDate: indiaDate(new Date()), challanNumber: '', bsrCode: '', accountId: '', deductionIds: [] });

/** What the ticked deductions come to, to compare with the challan. */
export const tickedTotal = (deductions: readonly Pick<Deduction, 'id' | 'amount'>[], ticked: readonly string[]) =>
  sum(deductions.filter((d) => ticked.includes(d.id)).map((d) => d.amount)).toFixed(2);

/** "2. 3 Nov 2026, Shree Transport, 194C: ₹500.00". The number is its row's, so two alike can be told apart. */
export const deductionLabel = (n: number, d: Pick<Deduction, 'businessDate' | 'partyName' | 'amount'>, section: string) =>
  `${n}. ${formatDate(d.businessDate)}, ${d.partyName}, ${section}: ${formatMoney(d.amount)}`;

/** The document a deduction was booked on: its word, its page, and the key that page needs. */
export const SOURCES = {
  expenses: { label: 'books.tdsDeposit.source.expenses', path: '/accounts/expenses', perm: 'expenses:read' },
  payments: { label: 'books.tdsDeposit.source.payments', path: '/accounts/payments', perm: 'payments:read' },
  purchase_bills: { label: 'books.tdsDeposit.source.purchase_bills', path: '/purchases/bills', perm: 'purchasing:read' },
} as const;
export const sourceOf = (table: string) => (Object.hasOwn(SOURCES, table) ? SOURCES[table as keyof typeof SOURCES] : null);

/** A deduction's state as the list can know it: paid, a cancelled booking's reversal, or neither. */
export const stateOf = (d: Pick<Deduction, 'deposited' | 'amount'>) =>
  (d.deposited ? 'deposited' : d.amount.startsWith('-') ? 'reversal' : 'not');
