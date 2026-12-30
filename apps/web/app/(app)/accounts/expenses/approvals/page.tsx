'use client';
// Expense cash approvals (RAD-168 on RAD-152's `expense-cash` approval routes, ADR-007 §8, RAD-38): expenses paid in cash
// past the day's limit, oldest first, for someone other than the asker holding payments:approve. What approving posts is
// read from the approval's own version, so what's shown is what's approved; Approve posts the expense, or Reject with a
// reason leaves it a draft. The server re-checks everything; the screen words its refusals.
import { formatMoment } from '@radcore/lib-common';
import { expenseCashApproval } from '@radcore/lib-accounts/contract';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { t } from '../../../../../lib/i18n/index.ts';
import { ApprovalQueue } from '../../../approval-review.tsx';
import { who, Review } from './review.tsx';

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
