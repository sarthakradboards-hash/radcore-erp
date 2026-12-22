'use client';
// Create invoice (RAD-225 on handBackRepaired, jobs:hand_back): a repaired job at `ready` is billed from its approved estimate
// and handed back, paid now in cash or by card, or left to be paid later from the invoice (Register payment). A job under
// warranty has nothing to pay: the same step closes it, and says so. The server holds every rule.
import { dateString, formatMoney, indiaDate, moneyString } from '@radcore/lib-common';
import { getEstimate, getJob, getJobWork, handBackRepaired } from '@radcore/lib-service/contract';
import Link from 'next/link';
import { useState } from 'react';
import { useWatch } from 'react-hook-form';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { ApiError } from '../../../../../lib/api-client.ts';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { issueWords } from '../../../sales/issue-words.ts';
import { QUICK_BILL_MESSAGES } from '../../../sales/quick-bill/shared.ts';
import { MESSAGES } from './steps.tsx';

// What the desk can act on, in its words: the quick bill's (cash over the day's limit, the card's code) and the job's own.
const BILL_MESSAGES: Partial<Record<string, string>> = { ...QUICK_BILL_MESSAGES, ...MESSAGES, series_full: t('sales.err.series_full'),
  overpaid: t('jobs.bill.err.overpaid'), not_approved: t('jobs.bill.err.not_approved'), not_repaired: t('jobs.bill.err.not_repaired'),
  invoice_too_late: t('jobs.bill.err.invoice_too_late'), no_estimate: t('jobs.bill.err.no_estimate'), quick_bill_held: t('jobs.bill.err.quick_bill_held') };

/** A bill the checks refuse (needs_override) says what stops it and what can be done from here: a job has no hold or approval to ask for. */
function refusal(e: unknown): unknown {
  if (!(e instanceof ApiError) || e.code !== 'needs_override') return e;
  const codes = e.envelope.issues.map((i) => i.code);
  const has = (...c: string[]) => codes.some((x) => c.includes(x));
  const advice = [has('over_limit', 'overdue') ? t('jobs.bill.override.credit') : '', has('no_list_rate') ? t('jobs.bill.override.rate') : '',
    has('over_discount', 'below_cost', 'cost_unknown') || codes.length === 0 ? t('jobs.bill.override.approval') : ''].filter((x) => x !== '');
  const lead = codes.length === 0 ? [] : [t('jobs.bill.override.lead', { issues: [...new Set(codes)].map(issueWords).join('; ') })];
  return new ApiError(e.status, { ...e.envelope, message: [...lead, ...advice].join(' '), issues: [] });
}

/** Payment is for a bill with something to pay: not a warranty close, and no amount or code when it is left for later. */
function PaymentFields({ warranty }: { warranty: boolean }) {
  const method = useWatch({ name: 'method' });
  if (warranty) return null;
  return (
    <>
      <SelectField name="method" label={t('jobs.bill.method')} options={[{ value: 'cash', label: t('jobs.bill.cash') }, { value: 'card', label: t('jobs.bill.card') },
        { value: 'later', label: t('jobs.bill.later') }]} />
      {method === 'later' ? null : <TextField name="amount" label={t('sales.invoice.pay.amount')} inputMode="decimal" autoComplete="off" />}
      {method === 'card' ? <TextField name="approvalCode" label={t('jobs.bill.code')} autoComplete="off" /> : null}
    </>
  );
}

const schema = z.object({
  businessDate: dateString(), method: z.enum(['later', 'cash', 'card']), amount: z.string().trim(), approvalCode: z.string().trim(),
}).superRefine((v, ctx) => {
  if (v.method === 'later') return;
  if (!moneyString().safeParse(v.amount).success) ctx.addIssue({ code: 'custom', path: ['amount'], message: t('books.pay.err.amount') });
  if (v.method === 'card' && v.approvalCode === '') ctx.addIssue({ code: 'custom', path: ['approvalCode'], message: t('jobs.bill.code.err') });
});

export type Billed = { id: string; number: string } | null;

export function HandBack({ id, status, warranty, toHeading, billed, onBilled }: { id: string; status: string; warranty: boolean; toHeading: () => void; billed: Billed; onBilled: (b: Billed) => void }) {
  const may = useMe().permissions.includes('jobs:hand_back');
  const ready = may && status === 'ready';
  const work = useApiQuery(getJobWork, { id }, { enabled: ready });
  // Without estimates:read the total can't be read, and the bill is still made: the amount is left empty.
  const mayRead = useMe().permissions.includes('estimates:read');
  const estimate = useApiQuery(getEstimate, { id }, { enabled: ready && mayRead });
  const bill = useApiMutation(handBackRepaired, { invalidates: [getJob, getJobWork] });
  const [open, setOpen] = useState(false);
  const due = estimate.data?.amountDue ?? null;
  // The amount is prefilled when the dialog opens, so it opens once the estimate has answered.
  const reading = mayRead && estimate.data === undefined && estimate.error === null;
  const total = estimate.data !== undefined ? (due === null ? t('jobs.bill.noTotal') : t('jobs.bill.body', { total: formatMoney(due) }))
    : estimate.error !== null || !mayRead ? t('jobs.bill.totalUnread') : undefined;
  return (
    <>
      {billed === null ? null : <Link className="kit-button" href={`/sales/invoices/${billed.id}`}>{t('jobs.bill.open', { number: billed.number })}</Link>}
      {ready && billed === null && work.data?.outcome === 'repaired' ? (
        <button type="button" className="kit-button kit-button-primary" aria-disabled={reading} onClick={() => { if (!reading) setOpen(true); }}>{t(warranty ? 'jobs.bill.warranty' : 'jobs.bill.create')}</button>
      ) : null}
      {!open ? null : (
        <FormDialog onOpenChange={setOpen} title={t(warranty ? 'jobs.bill.warranty' : 'jobs.bill.create')} {...(total === undefined ? {} : { description: total })}
          schema={schema} messages={BILL_MESSAGES} cancel={t('workshop.cancel')} action={t(warranty ? 'jobs.bill.warranty' : 'jobs.bill.create')}
          defaultValues={{ businessDate: indiaDate(new Date()), method: warranty ? 'later' : 'cash', amount: warranty ? '' : due ?? '', approvalCode: '' }}
          onSubmit={async (v) => {
            const payments = v.method === 'later' ? [] : [v.method === 'cash' ? { method: 'cash' as const, amount: v.amount }
              : { method: 'card' as const, amount: v.amount, approvalCode: v.approvalCode }];
            const done = await bill.submit({ id, businessDate: v.businessDate, payments: warranty ? [] : payments }).catch((e: unknown) => { throw refusal(e); });
            onBilled(done.invoice);
            setOpen(false);
            toHeading();
            later(t(warranty ? 'jobs.bill.warranty.done' : 'jobs.bill.done', { number: done.invoice.number }));
          }}>
          <TextField name="businessDate" label={t('sales.date')} type="date" />
          <PaymentFields warranty={warranty} />
        </FormDialog>
      )}
    </>
  );
}
