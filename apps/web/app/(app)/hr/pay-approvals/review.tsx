'use client';
// A pay approval under review (RAD-272): its own page and Approvals both open it from here.
import { dec, formatDate, formatMoney, isMasked, sum } from '@radcore/lib-common';
import { getPay, listPayrollMonths, monthApproval, type salaryApproval } from '@radcore/lib-payroll/contract';
import { Fragment } from 'react';
import type { z } from 'zod';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ApprovalReview } from '../../approval-review.tsx';
import { HR_MESSAGES } from '../shared.ts';
import { monthText } from '../../../../lib/month.ts';

type Pending = { id: string; recordId: string; requestedAt: string; requestedBy: { displayName: string | null } };
export type Approval = typeof salaryApproval;
export const who = (p: Pending['requestedBy']) => p.displayName ?? '—';
const text = (v: unknown) => (typeof v === 'string' ? v : '');

type Pay = z.output<typeof getPay.output>;

/** The version's figures, read plainly: what the server hashed is what is shown, with the approved ones in force beside it. */
function facts(v: unknown, pay?: Pay): [string, string][] | null {
  if (v === null || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (Array.isArray(r['payslips'])) {
    const slips = r['payslips'] as { name?: string; code?: string; paidDays?: string; net?: string; adjustment?: string; adjustmentReason?: string | null }[];
    return [[t('hr.pr.col.month'), monthText(text(r['month']))], [t('hr.pr.col.total'), formatMoney(sum(slips.map((s) => dec(s.net ?? '0'))))],
      ...slips.map((s): [string, string] => [`${s.name ?? ''} (${s.code ?? ''})`, t('hr.payApprovals.slip', { days: s.paidDays ?? '', net: formatMoney(s.net ?? '0') })
        + (dec(s.adjustment ?? '0').isZero() ? '' : t('hr.payApprovals.adjusted', { amount: formatMoney(s.adjustment ?? '0'), reason: s.adjustmentReason ?? '' }))])];
  }
  const base: [string, string][] = [[t('hr.payApprovals.employee'), `${text(r['name'])} (${text(r['code'])})`], [t('hr.pay.from'), formatDate(text(r['fromDate']))]];
  // Newest first, so the first approved row from before the new date is the one it replaces: a row from that date is this one, once approved. Masked figures aren't shown.
  const inForce = <T extends { status: string; fromDate: string }>(rows: readonly T[] | undefined) => rows?.find((x) => x.status === 'approved' && x.fromDate < text(r['fromDate']));
  const beside = (next: string, now: unknown, say: (x: string) => string) => (typeof now !== 'string' || isMasked(now) ? next : t('hr.payApprovals.was', { next, now: say(now) }));
  const pf = (full: boolean) => t(full ? 'hr.pay.pf.full' : 'hr.pay.pf.ceiling');
  if (typeof r['basic'] === 'string') {
    const old = inForce(pay?.salaries);
    return [...base, ...(['basic', 'hra', 'otherAllowances'] as const).map((k): [string, string] =>
      [t(k === 'otherAllowances' ? 'hr.pay.other' : `hr.pay.${k}`), beside(formatMoney(text(r[k])), old?.[k], formatMoney)]),
      [t('hr.pay.pf'), beside(pf(r['pfOnFullBasic'] === true), old === undefined ? undefined : pf(old.pfOnFullBasic), (x) => x)]];
  }
  if (typeof r['accountEnds'] === 'string') {
    const old = inForce(pay?.banks);
    const ends = (x: string) => t('hr.pay.ends', { end: x });
    return [...base, [t('hr.pay.holder'), beside(text(r['holder']), old?.holder, (x) => x)], [t('hr.pay.account'), beside(ends(text(r['accountEnds'])), old?.accountEnds, ends)],
      [t('hr.pay.ifsc'), beside(text(r['ifsc']), old?.ifsc, (x) => x)]];
  }
  return null;
}

function Figures({ version }: { version: unknown }) {
  const id = (version as { employeeId?: unknown } | null)?.employeeId;
  const pay = useApiQuery(getPay, { id: text(id) }, { enabled: typeof id === 'string' });
  const f = facts(version, pay.data);
  return f === null ? <p role="alert" className="kit-form-alert">{t('hr.payApprovals.unreadable')}</p> : (
    <>
      <dl className="admin-facts" aria-label={t('hr.payApprovals.figures')}>
        {f.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}
      </dl>
      {pay.error === null ? null : <p role="alert" className="kit-form-alert">{t('hr.payApprovals.noOld')}</p>}
    </>
  );
}

export function Review({ approval, id }: { approval: Approval | typeof monthApproval; id: string }) {
  return (
    <ApprovalReview approval={approval} id={id} refresh={[getPay, listPayrollMonths]} p="hr.payApprovals" ap={approval === monthApproval ? 'hr.payApprovals.month' : 'hr.payApprovals'} who={who} messages={HR_MESSAGES} focus
      mayApprove={(a) => facts(a.version) !== null}>
      {(a) => <Figures version={a.version} />}
    </ApprovalReview>
  );
}
