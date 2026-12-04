'use client';
// Expense cash approvals (RAD-168 on RAD-152's `expense-cash` approval routes, ADR-007 §8, RAD-38): expenses paid in cash
// past the day's limit, oldest first, for someone other than the asker holding payments:approve. What approving posts is
// read from the approval's own version, so what's shown is what's approved; Approve posts the expense, or Reject with a
// reason leaves it a draft. The server re-checks everything; the screen words its refusals.
import { formatDate, formatMoment, formatMoney } from '@radcore/lib-common';
import { expenseCashApproval, getExpense, listExpenses } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ApprovalQueue, ApprovalReview } from '../../../approval-review.tsx';
import { useMoneyAccounts } from '../../../sales/money-accounts.ts';
import { describedLines, EXPENSE_MESSAGES, namingLine, readCashVersion } from '../expense-values.ts';
import { LinesTable } from '../lines-table.tsx';

type Pending = { id: string; recordId: string; requestedAt: string; requestedBy: { displayName: string | null } };
const who = (p: Pending['requestedBy']) => p.displayName ?? t('books.expense.someone');
const href = (id: string) => `/accounts/expenses/${id}`;

function Review({ request }: { request: Pending }) {
  // The supplier's name isn't in the version; the expense gives it.
  const expense = useApiQuery(getExpense, { id: request.recordId });
  const accounts = useMoneyAccounts();
  return (
    <ApprovalReview approval={expenseCashApproval} id={request.id} refresh={[getExpense, listExpenses]} p="books.expense.approvals" who={who}
      messages={EXPENSE_MESSAGES} link={(id) => <Link href={href(id)}>{t('books.expense.approvals.open')}</Link>} focus refused={namingLine}
      // Approve only for figures on screen, with the supplier they're owed to named, and only while they're still current.
      mayApprove={(a) => readCashVersion(a.version) !== null && expense.data !== undefined}>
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

export default function ExpenseApprovalsPage() {
  const { permissions } = useMe();
  // Deciding needs the expense read too (the supplier's name, its page).
  const mayDecide = permissions.includes('payments:approve') && permissions.includes('expenses:read');
  return (
    <>
      <h1>{t('books.expense.approvals.title')}</h1>
      <p>{t('books.expense.approvals.intro')}</p>
      {!mayDecide ? <p>{t('books.expense.approvals.none')}</p> : (
        <ApprovalQueue approval={expenseCashApproval} p="books.expense.approvals" caption={t('books.expense.approvals.title')}
          empty={t('books.expense.approvals.empty')} who={who}
          label={(r, n) => t('books.expense.approvals.review.for', { n, who: who(r.requestedBy), when: formatMoment(r.requestedAt) })}>
          {(r) => <Review request={r} />}
        </ApprovalQueue>
      )}
    </>
  );
}
