'use client';
// Pay approvals (RAD-213 on the `salary-change` and `bank-change` approval routes, RAD-38; ADR-014 §3): changes waiting
// for someone other than their sender holding payroll:approve, oldest first. Each shows exactly what approving makes count (an
// account by its last 4 digits), and is approved as shown or rejected with a reason. The server refuses the sender.
import { formatMoment } from '@radcore/lib-common';
import { bankApproval, monthApproval, salaryApproval } from '@radcore/lib-payroll/contract';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { t } from '../../../../lib/i18n/index.ts';
import { ApprovalQueue } from '../../approval-review.tsx';
import { type Approval, who, Review } from './review.tsx';

function Queue({ approval, caption, whose = false }: { approval: Approval | typeof monthApproval; caption: string; whose?: boolean }) {
  return (
    <ApprovalQueue approval={approval} p="hr.payApprovals" {...(whose ? { doc: { id: 'about', header: t('hr.payApprovals.employee'), cell: (r) => r.about?.name ?? '—' } } : {})} caption={caption} empty={t('hr.payApprovals.empty')} who={who}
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
              <Queue whose approval={salaryApproval} caption={t('hr.payApprovals.salaries')} />
              <Queue whose approval={bankApproval} caption={t('hr.payApprovals.banks')} />
              <Queue approval={monthApproval} caption={t('hr.payApprovals.months')} />
            </>
          ) : <p className="admin-notice">{t('hr.err.pay_read_needed')}</p>}
        </>
      )}
    </>
  );
}
