'use client';
// A pay approval under review (RAD-272): its own page and Approvals both open it from here.
import { dec, formatDate, formatMoney, sum } from '@radcore/lib-common';
import { getPay, listPayrollMonths, type monthApproval, type salaryApproval } from '@radcore/lib-payroll/contract';
import { Fragment } from 'react';
import { t } from '../../../../lib/i18n/index.ts';
import { ApprovalReview } from '../../approval-review.tsx';
import { HR_MESSAGES } from '../shared.ts';
import { monthText } from '../../../../lib/month.ts';

type Pending = { id: string; recordId: string; requestedAt: string; requestedBy: { displayName: string | null } };
export type Approval = typeof salaryApproval;
export const who = (p: Pending['requestedBy']) => p.displayName ?? '—';
const text = (v: unknown) => (typeof v === 'string' ? v : '');

/** The version's figures, read plainly: what the server hashed is what is shown. */
function facts(v: unknown): [string, string][] | null {
  if (v === null || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (Array.isArray(r['payslips'])) {
    const slips = r['payslips'] as { name?: string; code?: string; paidDays?: string; net?: string; adjustment?: string; adjustmentReason?: string | null }[];
    return [[t('hr.pr.col.month'), monthText(text(r['month']))], [t('hr.pr.col.total'), formatMoney(sum(slips.map((s) => dec(s.net ?? '0'))))],
      ...slips.map((s): [string, string] => [`${s.name ?? ''} (${s.code ?? ''})`, t('hr.payApprovals.slip', { days: s.paidDays ?? '', net: formatMoney(s.net ?? '0') })
        + (dec(s.adjustment ?? '0').isZero() ? '' : t('hr.payApprovals.adjusted', { amount: formatMoney(s.adjustment ?? '0'), reason: s.adjustmentReason ?? '' }))])];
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

export function Review({ approval, id }: { approval: Approval | typeof monthApproval; id: string }) {
  return (
    <ApprovalReview approval={approval} id={id} refresh={[getPay, listPayrollMonths]} p="hr.payApprovals" ap={approval === monthApproval ? 'hr.payApprovals.month' : 'hr.payApprovals'} who={who} messages={HR_MESSAGES} focus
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
  );
}
