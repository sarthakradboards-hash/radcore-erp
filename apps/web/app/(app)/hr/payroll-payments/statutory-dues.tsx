'use client';
// What payroll owes the authorities (RAD-237, ADR-014 §7): PF, ESIC, PT, LWF and salary TDS by month, what is paid and what is
// left; paying over by challan from a bank account (payroll:pay), and cancelling one recorded wrongly.
import { dateString, dec, formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { listMoneyAccounts } from '@radcore/lib-accounts/contract';
import { cancelStatutoryPayment, listStatutoryDues, listStatutoryPayments, payStatutory } from '@radcore/lib-payroll/contract';
import { useRef, useState } from 'react';
import { z } from 'zod';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { ApiError } from '../../../../lib/api-client.ts';
import { useApiList, useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { wholeList } from '../../admin/workshop/shared.ts';

type Due = z.output<typeof listStatutoryDues.output>['items'][number];
type Payment = z.output<typeof listStatutoryPayments.output>['items'][number];
const CODES = ['date_in_future', 'not_bank_account', 'nothing_owed', 'over_owed', 'period_locked', 'year_not_open', 'month_filed',
  'account_inactive', 'unknown_account', 'not_money_account', 'series_full', 'challan_used', 'not_posted', 'date_before_source', 'already_reversed', 'bank_matched'] as const;
const MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, t(`hr.sp.err.${c}` as MessageKey)]));
const shape = payStatutory.input.shape;
const schema = z.object({
  accountId: z.string().min(1, t('hr.sp.err.account')).pipe(shape.accountId),
  businessDate: z.string().min(1, t('hr.sp.err.date')).pipe(shape.businessDate),
  challanNumber: shape.challanNumber,
  amount: z.string().trim().pipe(shape.amount),
});
const cancelSchema = z.object({ businessDate: dateString(), reason: z.string().trim().min(1, t('hr.sp.err.reason')).max(500) });
const scheme = (s: string) => t(`hr.sp.scheme.${s}` as MessageKey);

export function StatutoryDues() {
  const may = useMe().permissions.includes('payroll:pay');
  const dues = useApiQuery(listStatutoryDues, {}, { enabled: may });
  const money = useApiQuery(listMoneyAccounts, {}, { enabled: may });
  const list = useApiList(listStatutoryPayments, { filter: {} }, { enabled: may });
  const pay = useApiMutation(payStatutory, { invalidates: [listStatutoryDues, listStatutoryPayments] });
  const cancel = useApiMutation(cancelStatutoryPayment, { invalidates: [listStatutoryDues, listStatutoryPayments] });
  const [paying, setPaying] = useState<Due | null>(null);
  // The open dialog reads its row from the latest figures, so a payment made meanwhile shows at once.
  const current = paying === null ? null : dues.data?.items.find((d) => d.scheme === paying.scheme && d.month === paying.month) ?? paying;
  const [cancelling, setCancelling] = useState<Payment | null>(null);
  // A pressed button goes with its row or dialog, so focus goes to the heading.
  const heading = useRef<HTMLHeadingElement>(null);
  const done = (message: string) => setTimeout(() => { heading.current?.focus(); later(message); }, 0);
  const duesColumns: Column<Due>[] = [
    { id: 'scheme', header: t('hr.sp.col.scheme'), cell: (d) => scheme(d.scheme) },
    { id: 'month', header: t('hr.pr.col.month'), cell: (d) => d.month },
    { id: 'people', header: t('hr.sp.col.people'), numeric: true, cell: (d) => d.people },
    { id: 'owed', header: t('hr.sp.col.owed'), numeric: true, cell: (d) => formatMoney(d.owed) },
    { id: 'paid', header: t('hr.sp.col.paid'), numeric: true, cell: (d) => formatMoney(d.paid) },
    { id: 'left', header: t('hr.sp.col.left'), numeric: true, cell: (d) => formatMoney(d.left) },
    { id: 'act', header: '', cell: (d) => (dec(d.left).gt(0) ? (
      <button type="button" className="kit-button" aria-label={t('hr.sp.payBtn', { scheme: scheme(d.scheme), month: d.month })} onClick={() => setPaying(d)}>{t('hr.sp.pay')}</button>) : null) },
  ];
  const paymentColumns: Column<Payment>[] = [
    { id: 'number', header: t('hr.sp.col.number'), cell: (p) => p.number },
    { id: 'date', header: t('hr.sp.col.date'), cell: (p) => formatDate(p.businessDate) },
    { id: 'scheme', header: t('hr.sp.col.scheme'), cell: (p) => `${scheme(p.scheme)}, ${p.month}` },
    { id: 'challan', header: t('hr.sp.challan'), cell: (p) => p.challanNumber },
    { id: 'account', header: t('hr.sp.account'), cell: (p) => p.accountName },
    { id: 'amount', header: t('hr.sp.col.amount'), numeric: true, cell: (p) => formatMoney(p.amount) },
    { id: 'status', header: t('hr.sp.col.status'), cell: (p) => t(p.cancelled ? 'hr.sp.cancelled' : 'hr.sp.recorded') },
    { id: 'cancel', header: '', cell: (p) => (p.cancelled ? null : (
      <button type="button" className="kit-button" aria-label={t('hr.sp.cancelBtn', { number: p.number })} onClick={() => setCancelling(p)}>{t('hr.sp.cancel')}</button>)) },
  ];
  if (!may) return <section aria-labelledby="sp-heading"><h2 id="sp-heading">{t('hr.sp.title')}</h2><p className="admin-notice">{t('hr.sp.cannot')}</p></section>;
  return (
    <section aria-labelledby="sp-heading">
      <h2 id="sp-heading" ref={heading} tabIndex={-1}>{t('hr.sp.title')}</h2>
      <p>{t('hr.sp.intro')}</p>
      <DataTable caption={t('hr.sp.dues')} columns={duesColumns} rowKey={(d) => `${d.scheme}-${d.month}`} empty={t('hr.sp.none')} list={wholeList(dues, (d) => d.items)} />
      <DataTable caption={t('hr.sp.payments')} columns={paymentColumns} rowKey={(p) => p.id} empty={t('hr.sp.noPayments')} list={list} />
      <FormDialog key={paying === null ? '' : `${paying.scheme}-${paying.month}`} open={paying !== null} onOpenChange={(o) => { if (!o) setPaying(null); }}
        title={t('hr.sp.payFor', { scheme: scheme(paying?.scheme ?? 'pf'), month: paying?.month ?? '' })}
        description={current !== null && !dec(current.left).gt(0) ? t('hr.sp.nothingLeft') : t('hr.sp.confirm', { left: formatMoney(current?.left ?? '0') })}
        schema={schema} defaultValues={{ accountId: '', businessDate: indiaDate(new Date()), challanNumber: '', amount: paying?.left ?? '' }}
        messages={MESSAGES} cancel={t('admin.cancel')} action={t('hr.sp.pay')}
        onSubmit={async (v) => {
          if (paying === null) return;
          // Someone else may have paid meanwhile: after either refusal the figures are fetched again, so what is left is right.
          const { number } = await pay.submit({ ...v, scheme: paying.scheme, month: paying.month }).catch((e: unknown) => {
            if (e instanceof ApiError && (e.code === 'nothing_owed' || e.code === 'over_owed')) void dues.refetch();
            throw e;
          });
          setPaying(null);
          done(t('hr.sp.paid', { number }));
        }}>
        <SelectField name="accountId" label={t('hr.sp.account')} placeholder={t('hr.pp.choose')}
          options={(money.data?.items ?? []).filter((a) => !a.cash).map((a) => ({ value: a.id, label: a.name }))} />
        <TextField name="businessDate" label={t('hr.sp.date')} type="date" />
        <TextField name="challanNumber" label={t('hr.sp.challan')} autoComplete="off" />
        <TextField name="amount" label={t('hr.sp.amount')} inputMode="decimal" autoComplete="off" />
      </FormDialog>
      <FormDialog key={cancelling?.id ?? ''} open={cancelling !== null} onOpenChange={(o) => { if (!o) setCancelling(null); }}
        title={t('hr.sp.cancelTitle', { number: cancelling?.number ?? '' })} description={t('hr.sp.cancelBody')}
        schema={cancelSchema} defaultValues={{ businessDate: indiaDate(new Date()), reason: '' }} messages={MESSAGES} cancel={t('hr.sp.keep')} action={t('hr.sp.cancelSubmit')}
        onSubmit={async (v) => {
          if (cancelling === null) return;
          await cancel.submit({ id: cancelling.id, ...v });
          const { number } = cancelling;
          setCancelling(null);
          done(t('hr.sp.cancelled.done', { number }));
        }}>
        <TextField name="businessDate" label={t('hr.sp.cancelDate')} type="date" />
        <TextAreaField name="reason" label={t('hr.sp.reason')} />
      </FormDialog>
    </section>
  );
}
