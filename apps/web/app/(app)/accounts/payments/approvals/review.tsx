'use client';
// A payment in cash past the limit under review (RAD-272): its own page and Approvals both open it from here.
import { formatDate, formatMoney } from '@radcore/lib-common';
import { cashLimitApproval, getPaymentContract, listPaymentsContract } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ApprovalReview, onScreen } from '../../../approval-review.tsx';
import { PAYMENT_MESSAGES } from '../payment-form.tsx';

type Pending = { id: string; recordId: string; requestedAt: string; requestedBy: { displayName: string | null } };
export const who = (p: Pending['requestedBy']) => p.displayName ?? t('books.expense.someone');

const CODES = ['own_request', 'approver_too_new', 'version_changed', 'not_pending', 'credit_not_posted', 'wrong_credit', 'exceeds_credit'] as const;
const MESSAGES: Partial<Record<string, string>> = { ...PAYMENT_MESSAGES, ...Object.fromEntries(CODES.map((c) => [c, t(`books.pay.approvals.err.${c}`)])) };

type Version = { kind: 'receipt' | 'payment' | 'refund'; businessDate: string; amount: string };
const readVersion = (v: unknown): Version | null => {
  const r = v as Partial<Version> | null;
  return r !== null && typeof r === 'object' && typeof r.kind === 'string' && typeof r.businessDate === 'string' && typeof r.amount === 'string' ? (r as Version) : null;
};

export function Review({ request }: { request: Pending }) {
  // The version names the party and the account by id; the payment gives their names.
  const payment = useApiQuery(getPaymentContract, { id: request.recordId });
  return (
    <ApprovalReview approval={cashLimitApproval} id={request.id} refresh={[getPaymentContract, listPaymentsContract]} p="books.pay.approvals" who={who}
      messages={MESSAGES} link={(id) => <Link href={`/accounts/payments/${id}`}>{t('books.pay.approvals.open')}</Link>} focus
      refused={(e) => e} mayApprove={(a) => readVersion(a.version) !== null && onScreen(payment)}>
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
