'use client';
// Payroll payments (RAD-216, ADR-014 §6): an approved month's payslips, paid from a cash or bank account. D-20: this
// screen shows a month's count and total, never a person's pay; "Pay what's left" records every unpaid payslip as one entry.
import { HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { formatMoney } from '@radcore/lib-common';
import { listMoneyAccounts } from '@radcore/lib-accounts/contract';
import { listPayrollMonths, payMonth } from '@radcore/lib-payroll/contract';
import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField } from '../../../../components/ui/form/fields.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { wholeList } from '../../admin/workshop/shared.ts';
import { HR_MESSAGES } from '../shared.ts';
import { StatutoryDues } from './statutory-dues.tsx';
import { monthText } from '../../../../lib/month.ts';

type Month = z.output<typeof listPayrollMonths.output>['items'][number];
const schema = z.object({ accountId: payMonth.input.shape.accountId.min(1, t('hr.pp.err.account')) });

export default function PayrollPaymentsPage() {
  const may = useMe().permissions.includes('payroll:pay');
  const months = useApiQuery(listPayrollMonths, {}, { enabled: may });
  const money = useApiQuery(listMoneyAccounts, {}, { enabled: may });
  const pay = useApiMutation(payMonth, { invalidates: [listPayrollMonths] });
  const [paying, setPaying] = useState<Month | null>(null);
  const columns: Column<Month>[] = [
    { id: 'month', header: t('hr.pr.col.month'), cell: (m) => monthText(m.month) },
    { id: 'status', header: t('hr.pr.col.status'), cell: (m) => (m.waits ? t('hr.pr.waits') : t(`hr.pr.status.${m.status}` as MessageKey)) },
    { id: 'left', header: t('hr.pp.col.left'), cell: (m) => m.unpaidCount },
    { id: 'total', header: t('hr.pp.col.leftTotal'), cell: (m) => (m.unpaidTotal === null ? '—' : formatMoney(m.unpaidTotal)) },
    { id: 'act', header: '', cell: (m) => (m.status === 'approved' && m.unpaidCount > 0 ? (
      <button type="button" className="kit-button" aria-label={t('hr.pp.payBtn', { month: monthText(m.month) })} onClick={() => setPaying(m)}>{t('hr.pp.pay')}</button>) : null) },
  ];
  if (!may) return <PageState title={t('hr.pp.title')} action={<HomeLink />}><p>{t('hr.sp.cannot')}</p></PageState>;
  return (
    <>
      <h1>{t('hr.pp.title')}</h1>
      <p>{t('hr.pp.intro')}</p>
      <DataTable caption={t('hr.pr.months')} columns={columns} rowKey={(m) => m.id} empty={t('hr.pr.none')} list={wholeList(months, (d) => d.items)} />
      {money.error !== null ? <p role="alert" className="kit-form-alert">{t('hr.pp.accountsFailed')}</p>
        : money.data !== undefined && money.data.items.length === 0 ? <p>{t('hr.pp.noAccounts')} <Link href="/accounts/chart">{t('hr.pp.noAccountsLink')}</Link></p> : null}
      <StatutoryDues />
      <FormDialog key={paying?.id ?? ''} open={paying !== null} onOpenChange={(o) => { if (!o) setPaying(null); }}
        title={t('hr.pp.payFor', { month: monthText(paying?.month ?? '') })} description={t(paying?.unpaidCount === 1 ? 'hr.pp.confirmOne' : 'hr.pp.confirm', { n: String(paying?.unpaidCount ?? 0), total: paying?.unpaidTotal == null ? '—' : formatMoney(paying.unpaidTotal) })}
        schema={schema} defaultValues={{ accountId: '' }} messages={HR_MESSAGES} cancel={t('admin.cancel')} action={t('hr.pp.pay')}
        onSubmit={async (v) => {
          await pay.submit({ id: paying?.id ?? '', accountId: v.accountId });
          setPaying(null);
          later(t('hr.pp.paid'));
        }}>
        <SelectField name="accountId" label={t('hr.pp.account')} placeholder={t('hr.pp.choose')} options={(money.data?.items ?? []).map((a) => ({ value: a.id, label: a.name }))} />
      </FormDialog>
    </>
  );
}
