'use client';
// An employee's pay (RAD-213, ADR-014 §3, D-20): salaries and bank accounts by date, newest first. Every figure and
// account comes masked without pay:read; with it, an account shows its last 4 digits until "Show". HR, admin or owner
// (pay:write) proposes a change from a date; admin or owner, never the sender, approves it in Pay approvals.
import { formatDate, formatMoney, isMasked, type Masked } from '@radcore/lib-common';
import { getPay, proposeBank, proposeSalary, showAccount } from '@radcore/lib-payroll/contract';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { CheckboxField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { Pii } from '../../../../../components/ui/masked.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';
import { wholeList } from '../../../admin/workshop/shared.ts';
import { failure, HR_MESSAGES } from '../../shared.ts';

type Pay = z.output<typeof getPay.output>;
const amount = (v: string | Masked) => (isMasked(v) ? <Pii value={v} /> : formatMoney(v));
const status = (s: string) => t(`hr.pay.status.${s}` as MessageKey);
const salarySchema = z.object({ fromDate: proposeSalary.input.shape.fromDate, basic: proposeSalary.input.shape.basic,
  hra: proposeSalary.input.shape.hra, otherAllowances: proposeSalary.input.shape.otherAllowances, pfOnFullBasic: z.boolean() });
const bankSchema = z.object({ fromDate: proposeBank.input.shape.fromDate, holder: proposeBank.input.shape.holder,
  accountNumber: proposeBank.input.shape.accountNumber, ifsc: proposeBank.input.shape.ifsc });

function Account({ id, ends }: { id: string; ends: string | Masked }) {
  const [shown, setShown] = useState(false);
  const mayShow = useMe().permissions.includes('pay:read');
  const whole = useApiQuery(showAccount, { id }, { enabled: shown });
  if (isMasked(ends)) return <Pii value={ends} />;
  const number = shown ? whole.data?.accountNumber : undefined;
  // A failed read says so and offers Show again, which retries (auditor-3 on #695).
  const failed = shown && whole.error !== null;
  const hiding = typeof number === 'string' && !failed;
  const busy = shown && whole.isFetching && !failed;
  return (
    <>
      {hiding ? number : t('hr.pay.ends', { end: ends })}{' '}
      {mayShow ? (
        <button type="button" className="kit-button" aria-label={t(hiding ? 'hr.pay.hideFor' : 'hr.pay.showFor', { end: ends })}
          aria-busy={busy} onClick={() => { if (busy) return; if (failed) void whole.refetch(); else setShown(!shown); }}>
          {busy ? t('hr.pay.showing') : t(hiding ? 'hr.pay.hide' : 'hr.pay.show')}
        </button>
      ) : null}
      {failed ? <span role="alert" className="kit-form-alert">{failure(whole.error)}</span> : null}
    </>
  );
}

export function PaySection({ id, name }: { id: string; name: string }) {
  const mayWrite = useMe().permissions.includes('pay:write');
  const q = useApiQuery(getPay, { id });
  const refresh = { invalidates: [getPay] };
  const salary = useApiMutation(proposeSalary, refresh);
  const bank = useApiMutation(proposeBank, refresh);
  const [acting, setActing] = useState<'salary' | 'bank' | null>(null);
  const close = (open: boolean) => { if (!open) setActing(null); };
  const salaryColumns: Column<Pay['salaries'][number]>[] = [
    { id: 'from', header: t('hr.pay.from'), cell: (s) => formatDate(s.fromDate) },
    { id: 'basic', header: t('hr.pay.basic'), cell: (s) => amount(s.basic) },
    { id: 'hra', header: t('hr.pay.hra'), cell: (s) => amount(s.hra) },
    { id: 'other', header: t('hr.pay.other'), cell: (s) => amount(s.otherAllowances) },
    { id: 'pf', header: t('hr.pay.pf'), cell: (s) => t(s.pfOnFullBasic ? 'hr.pay.pf.full' : 'hr.pay.pf.ceiling') },
    { id: 'status', header: t('hr.col.stage'), cell: (s) => status(s.status) },
  ];
  const bankColumns: Column<Pay['banks'][number]>[] = [
    { id: 'from', header: t('hr.pay.from'), cell: (b) => formatDate(b.fromDate) },
    { id: 'holder', header: t('hr.pay.holder'), cell: (b) => <Pii value={b.holder} /> },
    { id: 'account', header: t('hr.pay.account'), cell: (b) => <Account id={b.id} ends={b.accountEnds} /> },
    { id: 'ifsc', header: t('hr.pay.ifsc'), cell: (b) => <Pii value={b.ifsc} /> },
    { id: 'status', header: t('hr.col.stage'), cell: (b) => status(b.status) },
  ];
  return (
    <section aria-labelledby="pay-title">
      <h2 id="pay-title" tabIndex={-1}>{t('hr.pay.title')}</h2>
      <p>{t('hr.pay.intro')}</p>
      {mayWrite ? (
        <div className="admin-toolbar">
          <button type="button" className="kit-button" onClick={() => setActing('salary')}>{t('hr.pay.changeSalary')}</button>
          <button type="button" className="kit-button" onClick={() => setActing('bank')}>{t('hr.pay.changeBank')}</button>
        </div>
      ) : null}
      <DataTable caption={t('hr.pay.salaries')} columns={salaryColumns} rowKey={(s) => s.id} list={wholeList(q, (d) => d.salaries)} empty={t('hr.pay.none')} />
      <DataTable caption={t('hr.pay.banks')} columns={bankColumns} rowKey={(b) => b.id} list={wholeList(q, (d) => d.banks)} empty={t('hr.pay.none')} />

      <FormDialog open={acting === 'salary'} onOpenChange={close} title={t('hr.pay.changeSalary.title', { name })} description={t('hr.pay.waits')}
        schema={salarySchema} defaultValues={{ fromDate: '', basic: '', hra: '0', otherAllowances: '0', pfOnFullBasic: false }} messages={HR_MESSAGES}
        cancel={t('admin.cancel')} action={t('hr.pay.send')} onSubmit={async (v) => {
          await salary.submit({ employeeId: id, ...v });
          setActing(null);
          later(t('hr.pay.sent'));
        }}>
        <TextField name="fromDate" label={t('hr.pay.from')} type="date" />
        <TextField name="basic" label={t('hr.pay.basic')} inputMode="decimal" autoComplete="off" />
        <TextField name="hra" label={t('hr.pay.hra')} inputMode="decimal" autoComplete="off" />
        <TextField name="otherAllowances" label={t('hr.pay.other')} inputMode="decimal" autoComplete="off" />
        <CheckboxField name="pfOnFullBasic" label={t('hr.pay.pf.fullLabel')} />
      </FormDialog>

      <FormDialog open={acting === 'bank'} onOpenChange={close} title={t('hr.pay.changeBank.title', { name })} description={t('hr.pay.waits')}
        schema={bankSchema} defaultValues={{ fromDate: '', holder: name, accountNumber: '', ifsc: '' }} messages={HR_MESSAGES}
        cancel={t('admin.cancel')} action={t('hr.pay.send')} onSubmit={async (v) => {
          await bank.submit({ employeeId: id, ...v });
          setActing(null);
          later(t('hr.pay.sent'));
        }}>
        <TextField name="fromDate" label={t('hr.pay.from')} type="date" />
        <TextField name="holder" label={t('hr.pay.holder')} autoComplete="off" />
        <TextField name="accountNumber" label={t('hr.pay.accountNumber')} inputMode="numeric" autoComplete="off" />
        <TextField name="ifsc" label={t('hr.pay.ifsc')} autoComplete="off" />
      </FormDialog>
    </section>
  );
}
