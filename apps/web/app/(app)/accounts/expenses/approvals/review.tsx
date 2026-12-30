'use client';
// An expense paid in cash under review (RAD-272): its own page and Approvals both open it from here.
import { formatDate, formatMoney } from '@radcore/lib-common';
import { expenseCashApproval, getExpense, listExpenses } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ApprovalReview, onScreen } from '../../../approval-review.tsx';
import { useMoneyAccounts } from '../../../sales/money-accounts.ts';
import { describedLines, EXPENSE_MESSAGES, namingLine, readCashVersion } from '../expense-values.ts';
import { LinesTable } from '../lines-table.tsx';

type Pending = { id: string; recordId: string; requestedAt: string; requestedBy: { displayName: string | null } };
export const who = (p: Pending['requestedBy']) => p.displayName ?? t('books.expense.someone');
const href = (id: string) => `/accounts/expenses/${id}`;

export function Review({ request }: { request: Pending }) {
  // The supplier's name isn't in the version; the expense gives it.
  const expense = useApiQuery(getExpense, { id: request.recordId });
  const accounts = useMoneyAccounts();
  return (
    <ApprovalReview approval={expenseCashApproval} id={request.id} refresh={[getExpense, listExpenses]} p="books.expense.approvals" who={who}
      messages={EXPENSE_MESSAGES} link={(id) => <Link href={href(id)}>{t('books.expense.approvals.open')}</Link>} focus refused={namingLine}
      // Approve only for figures on screen, with the supplier they're owed to named, and only while they're still current.
      mayApprove={(a) => readCashVersion(a.version) !== null && onScreen(expense)}>
      {(a) => {
        const v = readCashVersion(a.version);
        const paidFrom = !Array.isArray(accounts) ? undefined : accounts.find((x) => x.value === v?.payFromAccountId)?.label;
        return (
          <>
            {expense.error !== null ? <p role="alert" className="kit-form-alert">{t('books.expense.approvals.cannotRead')}</p> : null}
            {v === null ? <p role="alert" className="kit-form-alert">{t('books.expense.approvals.unreadable')}</p> : (
              <>
                <dl className="admin-facts" aria-label={t('books.expense.approvals.figures')}>
                  <dt>{t('books.expense.supplier')}</dt>
                  <dd>{expense.data === undefined ? t(expense.error === null ? 'loading' : 'books.expense.approvals.notRead')
                    : expense.data.supplierName ?? t('books.expense.noSupplier')}</dd>
                  <dt>{t('books.expense.supplierBill')}</dt><dd>{v.supplierInvoiceNumber}, {formatDate(v.supplierInvoiceDate)}</dd>
                  <dt>{t('books.expense.col.date')}</dt><dd>{formatDate(v.businessDate)}</dd>
                  <dt>{t('books.expense.col.paid')}</dt><dd>{paidFrom ?? t('books.expense.atOnce')}</dd>
                  <dt>{t('books.expense.col.total')}</dt><dd>{formatMoney(v.statedTotal)}</dd>
                </dl>
                <LinesTable caption={t('books.expense.lines')} lines={describedLines(v.lines, a.changed ? undefined : expense.data?.lines)} />
              </>
            )}
          </>
        );
      }}
    </ApprovalReview>
  );
}
