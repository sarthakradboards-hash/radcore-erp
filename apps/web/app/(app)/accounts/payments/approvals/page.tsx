'use client';
// Payment approvals (RAD-253 on the `cash-limit` approval routes, ADR-007 §8, RC-114): receipts, payments and refunds in cash
// past the day's limit, oldest first, for someone other than the asker holding payments:approve. The figures are read from
// the approval's own version, so what's shown is what's approved; Approve posts it, or Reject with a reason leaves it a draft.
import { formatMoment } from '@radcore/lib-common';
import { cashLimitApproval } from '@radcore/lib-accounts/contract';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { t } from '../../../../../lib/i18n/index.ts';
import { ApprovalQueue } from '../../../approval-review.tsx';
import { who, Review } from './review.tsx';

export default function PaymentApprovalsPage() {
  const { permissions } = useMe();
  // Deciding needs the payment read too (the party's and account's names, its page).
  const mayDecide = permissions.includes('payments:approve') && permissions.includes('payments:read');
  return (
    <>
      <h1>{t('books.pay.approvals.title')}</h1>
      <p>{t('books.pay.approvals.intro')}</p>
      {!mayDecide ? <p>{t('books.pay.approvals.none')}</p> : (
        <ApprovalQueue approval={cashLimitApproval} p="books.pay.approvals" caption={t('books.pay.approvals.title')}
          empty={t('books.pay.approvals.empty')} who={who}
          label={(r, n) => t('books.pay.approvals.review.for', { n, who: who(r.requestedBy), when: formatMoment(r.requestedAt) })}>
          {(r) => <Review request={r} />}
        </ApprovalQueue>
      )}
    </>
  );
}
