'use client';
// Pay approvals (RAD-213 on the `salary-change` and `bank-change` approval routes, RAD-38; ADR-014 §3): changes waiting
// for someone other than their sender holding pay:write, oldest first. Each shows exactly what approving makes count (an
// account by its last 4 digits), and is approved as shown or rejected with a reason. The server refuses the sender.
import { dec, formatDate, formatMoment, formatMoney, sum } from '@radcore/lib-common';
import { bankApproval, getPay, listPayrollMonths, monthApproval, salaryApproval } from '@radcore/lib-payroll/contract';
import { Fragment } from 'react';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { t } from '../../../../lib/i18n/index.ts';
import { ApprovalQueue, ApprovalReview } from '../../approval-review.tsx';
import { HR_MESSAGES } from '../shared.ts';

type Pending = { id: string; recordId: string; requestedAt: string; requestedBy: { displayName: string | null } };
type Approval = typeof salaryApproval;
const who = (p: Pending['requestedBy']) => p.displayName ?? '—';
const text = (v: unknown) => (typeof v === 'string' ? v : '');

/** The version's figures, read plainly: what the server hashed is what is shown. */
function facts(v: unknown): [string, string][] | null {
  if (v === null || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (Array.isArray(r['payslips'])) {
    const slips = r['payslips'] as { name?: string; code?: string; paidDays?: string; net?: string }[];
    return [[t('hr.pr.col.month'), text(r['month'])], [t('hr.pr.col.total'), formatMoney(sum(slips.map((s) => dec(s.net ?? '0'))))],
      ...slips.map((s): [string, string] => [`${s.name ?? ''} (${s.code ?? ''})`, t('hr.payApprovals.slip', { days: s.paidDays ?? '', net: formatMoney(s.net ?? '0') })])];
  }
  const base: [string, string][] = [[t('hr.payApprovals.employee'), `${text(r['name'])} (${text(r['code'])})`], [t('hr.pay.from'), formatDate(text(r['fromDate']))]];
  if (typeof r['basic'] === 'string') {
    return [...base, [t('hr.pay.basic'), formatMoney(text(r['basic']))], [t('hr.pay.hra'), formatMoney(text(r['hra']))],
      [t('hr.pay.other'), formatMoney(text(r['otherAllowances']))], [t('hr.pay.pf'), t(r['pfOnFullBasic'] === true ? 'hr.pay.pf.full' : 'hr.pay.pf.ceiling')]];
  }
  if (typeof r['accountEnds'] === 'string') {
    return [...base, [t('hr.pay.holder'), text(r['holder'])], [t('hr.pay.account'), t('hr.pay.ends', { end: text(r['accountEnds']) })], [t('hr.pay.ifsc'), text(r['ifsc'])]];
  }
  return null;
}

function Queue({ approval, caption }: { approval: Approval | typeof monthApproval; caption: string }) {
  return (
    <ApprovalQueue approval={approval} p="hr.payApprovals" caption={caption} empty={t('hr.payApprovals.empty')} who={who}
      label={(r, n) => t('hr.payApprovals.review.for', { n, who: who(r.requestedBy), when: formatMoment(r.requestedAt) })}>
      {(r) => (
        <ApprovalReview approval={approval} id={r.id} refresh={[getPay, listPayrollMonths]} p="hr.payApprovals" who={who} messages={HR_MESSAGES} focus
          mayApprove={(a) => facts(a.version) !== null}>
          {(a) => {
            const f = facts(a.version);
            return f === null ? <p role="alert" className="kit-form-alert">{t('hr.payApprovals.unreadable')}</p> : (
              <dl className="admin-facts" aria-label={t('hr.payApprovals.figures')}>
                {f.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}
              </dl>
            );
          }}
        </ApprovalReview>
      )}
    </ApprovalQueue>
  );
}

export default function PayApprovalsPage() {
  const perms = useMe().permissions;
  const may = perms.includes('pay:write');
  const mayApproveMonth = perms.includes('payroll:approve');
  // The server leaves a month out of the list for anyone who can't read pay, so it isn't shown as an empty queue.
  const mayReadPay = perms.includes('pay:read');
  return (
    <>
      <h1>{t('hr.payApprovals.title')}</h1>
      <p>{t('hr.payApprovals.intro')}</p>
      {!may && !mayApproveMonth ? <p className="admin-notice">{t('hr.payApprovals.none')}</p> : (
        <>
          {may ? <Queue approval={salaryApproval} caption={t('hr.payApprovals.salaries')} /> : null}
          {may ? <Queue approval={bankApproval} caption={t('hr.payApprovals.banks')} /> : null}
          {!mayApproveMonth ? null : mayReadPay ? <Queue approval={monthApproval} caption={t('hr.payApprovals.months')} />
            : <p className="admin-notice">{t('hr.payApprovals.monthsNeedPay')}</p>}
        </>
      )}
    </>
  );
}
