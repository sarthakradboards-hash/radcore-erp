'use client';
// Pay approvals (RAD-213 on the `salary-change` and `bank-change` approval routes, RAD-38; ADR-014 §3): changes waiting
// for someone other than their sender holding payroll:approve, oldest first. Each shows exactly what approving makes count (an
// account by its last 4 digits), and is approved as shown or rejected with a reason. The server refuses the sender.
import { formatMoment, formatMoney } from '@radcore/lib-common';
import { bankApproval, monthApproval, salaryApproval } from '@radcore/lib-payroll/contract';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { t } from '../../../../lib/i18n/index.ts';
import { monthText } from '../../../../lib/month.ts';
import { ApprovalQueue } from '../../approval-review.tsx';
import { type Approval, who, Review } from './review.tsx';

type Doc = NonNullable<Parameters<typeof ApprovalQueue>[0]['doc']>;
const whose: Doc = { id: 'about', header: t('hr.payApprovals.employee'), cell: (r) => r.about?.name ?? '—' };
// The month, its people and its total, as the list's `about` says them (empty for anyone who can't read pay).
const month: Doc = { id: 'about', header: t('hr.pr.col.month'), cell: ({ about: a }) => (a?.date == null ? '—' : [monthText(a.date.slice(0, 7)), a.note, formatMoney(a.amount ?? '0')].join(' · ')) };

function Queue({ approval, caption, doc }: { approval: Approval | typeof monthApproval; caption: string; doc: Doc }) {
  return (
    <ApprovalQueue approval={approval} p="hr.payApprovals" doc={doc} caption={caption} empty={t('hr.payApprovals.empty')} who={who}
      label={(r, n) => t('hr.payApprovals.review.for', { n, who: who(r.requestedBy), when: formatMoment(r.requestedAt) })}>
      {(r) => <Review approval={approval} id={r.id} />}
    </ApprovalQueue>
  );
}

export default function PayApprovalsPage() {
  const perms = useMe().permissions;
  const may = perms.includes('payroll:approve');
  // The server leaves pay changes and months out for anyone who can't read pay, so they aren't shown as empty queues.
  const mayReadPay = perms.includes('pay:read');
  return (
    <>
      <h1>{t('hr.payApprovals.title')}</h1>
      <p>{t('hr.payApprovals.intro')}</p>
      {!may ? <p className="admin-notice">{t('hr.payApprovals.none')}</p> : (
        <>
          {mayReadPay ? (
            <>
              <Queue doc={whose} approval={salaryApproval} caption={t('hr.payApprovals.salaries')} />
              <Queue doc={whose} approval={bankApproval} caption={t('hr.payApprovals.banks')} />
              <Queue doc={month} approval={monthApproval} caption={t('hr.payApprovals.months')} />
            </>
          ) : <p className="admin-notice">{t('hr.err.pay_read_needed')}</p>}
        </>
      )}
    </>
  );
}
