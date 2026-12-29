'use client';
// Payment approvals (RAD-253 on the `cash-limit` approval routes, ADR-007 §8, RC-114): receipts, payments and refunds in cash
// past the day's limit, oldest first, for someone other than the asker holding payments:approve. The figures are read from
// the approval's own version, so what's shown is what's approved; Approve posts it, or Reject with a reason leaves it a draft.
import { formatDate, formatMoment, formatMoney } from '@radcore/lib-common';
import { cashLimitApproval, getPaymentContract, listPaymentsContract } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ApprovalQueue, ApprovalReview } from '../../../approval-review.tsx';
import { PAYMENT_MESSAGES } from '../payment-form.tsx';

type Pending = { id: string; recordId: string; requestedAt: string; requestedBy: { displayName: string | null } };
const who = (p: Pending['requestedBy']) => p.displayName ?? t('books.expense.someone');

const CODES = ['own_request', 'approver_too_new', 'version_changed', 'not_pending', 'credit_not_posted', 'wrong_credit', 'exceeds_credit'] as const;
const MESSAGES: Partial<Record<string, string>> = { ...PAYMENT_MESSAGES, ...Object.fromEntries(CODES.map((c) => [c, t(`books.pay.approvals.err.${c}`)])) };

type Version = { kind: 'receipt' | 'payment' | 'refund'; businessDate: string; amount: string };
const readVersion = (v: unknown): Version | null => {
  const r = v as Partial<Version> | null;
  return r !== null && typeof r === 'object' && typeof r.kind === 'string' && typeof r.businessDate === 'string' && typeof r.amount === 'string' ? (r as Version) : null;
};

function Review({ request }: { request: Pending }) {
  // The version names the party and the account by id; the payment gives their names.
  const payment = useApiQuery(getPaymentContract, { id: request.recordId });
  return (
    <ApprovalReview approval={cashLimitApproval} id={request.id} refresh={[getPaymentContract, listPaymentsContract]} p="books.pay.approvals" who={who}
      messages={MESSAGES} link={(id) => <Link href={`/accounts/payments/${id}`}>{t('books.pay.approvals.open')}</Link>} focus
      refused={(e) => e} mayApprove={(a) => readVersion(a.version) !== null && payment.data !== undefined}>
      {(a) => {
        const v = readVersion(a.version);
        if (payment.error !== null) return <p role="alert" className="kit-form-alert">{t('books.pay.approvals.unreadable')}</p>;
        if (v === null || payment.data === undefined) return <p>{t(v === null ? 'books.pay.approvals.unreadable' : 'loading')}</p>;
        return (
          <dl className="admin-facts" aria-label={t('books.pay.approvals.figures')}>
            <dt>{t('books.pay.kind')}</dt><dd>{t(`books.pay.kind.short.${v.kind}`)}</dd>
            <dt>{t('books.pay.rec.party')}</dt><dd>{payment.data.partyName}</dd>
            <dt>{t('books.pay.rec.date')}</dt><dd>{formatDate(v.businessDate)}</dd>
            <dt>{t('books.pay.rec.account')}</dt><dd>{payment.data.accountName}</dd>
            <dt>{t('books.pay.amount')}</dt><dd>{formatMoney(v.amount)}</dd>
          </dl>
        );
      }}
    </ApprovalReview>
  );
}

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
