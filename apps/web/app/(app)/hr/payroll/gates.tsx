'use client';
// What would stop the chosen month's approval, shown before it is prepared: each with its page, for whoever may open it.
import { payrollChecks } from '@radcore/lib-payroll/contract';
import Link from 'next/link';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';

export function Gates({ month }: { month: string }) {
  const may = useMe().permissions;
  const q = useApiQuery(payrollChecks, { month }, { enabled: may.includes('pay:read') && payrollChecks.input.shape.month.safeParse(month).success });
  if (q.data === undefined) return null;
  const { rulesConfirmed, missing } = q.data;
  const rates = missing.filter((m) => m !== 'work state');
  const gate = (text: string, href: string, link: string, perm: string) => (
    <p role="status" className="kit-form-alert">{text}{may.includes(perm) ? <> <Link href={href}>{link}</Link></> : null}</p>
  );
  return (
    <>
      {rulesConfirmed ? null : gate(t('hr.pr.gate.rules'), '/admin/settings', t('hr.pr.gate.rulesLink'), 'settings:read')}
      {rates.length === 0 ? null : gate(t('hr.pr.gate.rates', { rows: rates.join(', ') }), '/hr/statutory', t('hr.pr.gate.ratesLink'), 'payroll:setup')}
      {missing.includes('work state') ? gate(t('hr.pr.gate.state'), '/hr/employees', t('hr.pr.gate.stateLink'), 'employees:read') : null}
    </>
  );
}
