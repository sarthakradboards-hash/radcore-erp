'use client';
// What would stop the chosen month's approval, shown before it is prepared: each with its page, for whoever may open it.
import { payrollChecks } from '@radcore/lib-payroll/contract';
import Link from 'next/link';
import { Fragment } from 'react';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';

export function Gates({ month }: { month: string }) {
  const may = useMe().permissions;
  const q = useApiQuery(payrollChecks, { month }, { enabled: may.includes('pay:read') && may.includes('pay:write') && payrollChecks.input.shape.month.safeParse(month).success });
  if (q.data === undefined) return null;
  const { rulesConfirmed, missing, noState } = q.data;
  const gate = (text: string, href: string, link: string, perm: string) => (
    <p role="status" className="kit-form-alert">{text}{may.includes(perm) ? <> <Link href={href}>{link}</Link></> : null}</p>
  );
  return (
    <>
      {rulesConfirmed ? null : gate(t('hr.pr.gate.rules'), '/admin/settings', t('hr.pr.gate.rulesLink'), 'settings:read')}
      {missing.length === 0 ? null : gate(t('hr.pr.gate.rates', { rows: missing.join(', ') }), '/hr/statutory', t('hr.pr.gate.ratesLink'), 'payroll:setup')}
      {noState.length === 0 ? null : (
        <p role="status" className="kit-form-alert">{t('hr.pr.gate.state')}: {noState.map((w, i) => (
          <Fragment key={w.employeeId}>{i === 0 ? null : ', '}<Link href={`/hr/employees/${w.employeeId}`}>{w.name}</Link></Fragment>))}</p>
      )}
    </>
  );
}
