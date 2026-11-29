'use client';
// Recording a paid GST challan (RAD-169 on RAD-164's recordGstPayment), under payments:write and the bank accounts'
// money_accounts:read.
import { listGstPayments, recordGstPayment, type listMoneyAccounts } from '@radcore/lib-accounts/contract';
import { useId, useRef, useState } from 'react';
import type { z } from 'zod';
import { SelectField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { announce } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { HEADS, newPayment, PAYMENT_MESSAGES, paymentSchema } from './payment-values.ts';

type Accounts = z.output<typeof listMoneyAccounts.output>['items'];

export function PaymentForm({ banks }: { banks: Accounts | undefined }) {
  const headingId = useId();
  // The fresh form replaces the pressed button, so focus goes to the heading.
  const heading = useRef<HTMLHeadingElement>(null);
  const save = useApiMutation(recordGstPayment, { invalidates: [listGstPayments] });
  // Each payment starts a fresh form.
  const [made, setMade] = useState(0);
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>{t('gst.pay.record')}</h2>
      {banks === undefined ? <p>{t('loading')}</p> : (
        <Form key={made} aria-labelledby={headingId} schema={paymentSchema} saved={false} messages={PAYMENT_MESSAGES} defaultValues={newPayment()}
          onSubmit={async (v) => {
            const { number } = await save.submit(v);
            setMade((n) => n + 1);
            setTimeout(() => { heading.current?.focus(); announce(t('gst.pay.done', { number })); }, 0);
          }}>
          <TextField name="businessDate" label={t('gst.pay.date')} type="date" />
          <TextField name="cpin" label={t('gst.pay.cpin')} hint={t('gst.pay.cpin.hint')} inputMode="numeric" autoComplete="off" />
          <TextField name="cin" label={t('gst.pay.cin')} hint={t('gst.pay.cin.hint')} autoComplete="off" />
          <SelectField name="accountId" label={t('gst.pay.account')} placeholder={t('gst.pay.account.pick')}
            options={banks.filter((a) => !a.cash).map((a) => ({ value: a.id, label: a.name }))} />
          {HEADS.map((h) => <TextField key={h} name={h} label={t(`gst.pay.head.${h}`)} hint={t('gst.pay.head.hint')} inputMode="decimal" autoComplete="off" />)}
          <SubmitButton>{t('gst.pay.save')}</SubmitButton>
        </Form>
      )}
    </section>
  );
}
