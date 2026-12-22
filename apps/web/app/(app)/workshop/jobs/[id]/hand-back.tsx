'use client';
// Create invoice (RAD-225 on handBackRepaired, jobs:hand_back): a repaired job at `ready` is billed from its approved estimate
// and handed back, paid now in cash or by card, or left to be paid later from the invoice (Register payment). A job under
// warranty has nothing to pay: the same step closes it, and says so. The server holds every rule.
import { dateString, formatMoney, indiaDate, moneyString } from '@radcore/lib-common';
import { getEstimate, getJob, getJobWork, handBackRepaired } from '@radcore/lib-service/contract';
import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { MESSAGES } from './steps.tsx';

const schema = z.object({
  businessDate: dateString(), method: z.enum(['later', 'cash', 'card']), amount: z.string().trim(), approvalCode: z.string().trim(),
}).superRefine((v, ctx) => {
  if (v.method === 'later') return;
  if (!moneyString().safeParse(v.amount).success) ctx.addIssue({ code: 'custom', path: ['amount'], message: t('books.pay.err.amount') });
  if (v.method === 'card' && v.approvalCode === '') ctx.addIssue({ code: 'custom', path: ['approvalCode'], message: t('jobs.bill.code.err') });
});

export function HandBack({ id, status, warranty }: { id: string; status: string; warranty: boolean }) {
  const may = useMe().permissions.includes('jobs:hand_back');
  const ready = may && status === 'ready';
  const work = useApiQuery(getJobWork, { id }, { enabled: ready });
  const estimate = useApiQuery(getEstimate, { id }, { enabled: ready });
  const bill = useApiMutation(handBackRepaired, { invalidates: [getJob, getJobWork] });
  const [open, setOpen] = useState(false);
  const [billed, setBilled] = useState<{ id: string; number: string } | null>(null);
  const due = estimate.data?.amountDue ?? null;
  return (
    <>
      {billed === null ? null : <Link className="kit-button" href={`/sales/invoices/${billed.id}`}>{t('jobs.bill.open', { number: billed.number })}</Link>}
      {ready && work.data?.outcome === 'repaired' ? (
        <button type="button" className="kit-button kit-button-primary" onClick={() => setOpen(true)}>{t(warranty ? 'jobs.bill.warranty' : 'jobs.bill.create')}</button>
      ) : null}
      {!open ? null : (
        <FormDialog onOpenChange={setOpen} title={t(warranty ? 'jobs.bill.warranty' : 'jobs.bill.create')} description={due === null ? t('jobs.bill.noTotal') : t('jobs.bill.body', { total: formatMoney(due) })}
          schema={schema} messages={MESSAGES} cancel={t('workshop.cancel')} action={t(warranty ? 'jobs.bill.warranty' : 'jobs.bill.create')}
          defaultValues={{ businessDate: indiaDate(new Date()), method: warranty ? 'later' : 'cash', amount: warranty ? '' : due ?? '', approvalCode: '' }}
          onSubmit={async (v) => {
            const payments = v.method === 'later' ? [] : [v.method === 'cash' ? { method: 'cash' as const, amount: v.amount }
              : { method: 'card' as const, amount: v.amount, approvalCode: v.approvalCode }];
            const done = await bill.submit({ id, businessDate: v.businessDate, payments });
            setBilled(done.invoice);
            setOpen(false);
            later(t(warranty ? 'jobs.bill.warranty.done' : 'jobs.bill.done', { number: done.invoice.number }));
          }}>
          <TextField name="businessDate" label={t('sales.date')} type="date" />
          <SelectField name="method" label={t('jobs.bill.method')} options={[{ value: 'cash', label: t('jobs.bill.cash') }, { value: 'card', label: t('jobs.bill.card') },
            { value: 'later', label: t('jobs.bill.later') }]} />
          <TextField name="amount" label={t('sales.invoice.pay.amount')} inputMode="decimal" autoComplete="off" />
          <TextField name="approvalCode" label={t('jobs.bill.code')} autoComplete="off" />
        </FormDialog>
      )}
    </>
  );
}
