'use client';
// Recording a TDS deposit (RAD-168 on RAD-158's recordTdsDeposit), under payments:write: tick the deductions the challan
// pays (those still open, a page at a time), then the challan's own details and the bank account it was paid from.
import { formatMoney } from '@radcore/lib-common';
import { listMoneyAccounts, listTdsDeductions, recordTdsDeposit } from '@radcore/lib-accounts/contract';
import { useId, useRef, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { CheckboxesField, SelectField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { announce } from '../../../../components/ui/live-region.tsx';
import { useApiList, useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ShowMore } from '../bank/show-more.tsx';
import { DEPOSIT_MESSAGES, deductionLabel, depositSchema, newDeposit, tickedTotal, type Deduction, type DepositInput } from './deposit-values.ts';

function Total({ deductions }: { deductions: readonly Deduction[] }) {
  const { control } = useFormContext<DepositInput>();
  const ticked = useWatch({ control, name: 'deductionIds' });
  return (
    <dl className="admin-facts" aria-label={t('books.tdsDeposit.totals')}>
      <dt>{t('books.tdsDeposit.total')}</dt><dd>{formatMoney(tickedTotal(deductions, ticked))}</dd>
    </dl>
  );
}

export function DepositForm({ sectionName }: { sectionName: (id: string) => string }) {
  const headingId = useId();
  // The fresh form, or the line saying nothing's left, replaces the pressed button, so focus goes to the heading.
  const heading = useRef<HTMLHeadingElement>(null);
  const open = useApiList(listTdsDeductions, { filter: { open: true } });
  const money = useApiQuery(listMoneyAccounts, {});
  const save = useApiMutation(recordTdsDeposit, { invalidates: [listTdsDeductions] });
  // Each deposit starts a fresh form.
  const [made, setMade] = useState(0);
  const banks = money.data?.items.filter((a) => !a.cash);
  const body = open.error !== null || money.error !== null ? <p role="alert" className="kit-form-alert">{t('books.tdsDeposit.cannot')}</p>
    : open.isPending || banks === undefined ? <p>{t('loading')}</p>
    : open.items.length === 0 ? <p>{t('books.tdsDeposit.nothingOpen')}</p>
    : (
      <Form key={made} aria-labelledby={headingId} schema={depositSchema} saved={false} messages={DEPOSIT_MESSAGES} defaultValues={newDeposit()}
        onSubmit={async (v) => {
          const { number } = await save.submit(v);
          setMade((n) => n + 1);
          setTimeout(() => { heading.current?.focus(); announce(t('books.tdsDeposit.done', { number })); }, 0);
        }}>
        <CheckboxesField name="deductionIds" label={t('books.tdsDeposit.deductions')} hint={t('books.tdsDeposit.deductions.hint')}
          options={open.items.map((d, i) => ({ value: d.id, label: deductionLabel(i + 1, d, sectionName(d.sectionId)) }))} />
        <ShowMore list={open} label={t('books.tdsDeposit.more')} whole={t('books.tdsDeposit.allShown')} />
        <Total deductions={open.items} />
        <TextField name="businessDate" label={t('books.tdsDeposit.date')} type="date" />
        <TextField name="challanNumber" label={t('books.tdsDeposit.challan')} autoComplete="off" />
        <TextField name="bsrCode" label={t('books.tdsDeposit.bsr')} hint={t('books.tdsDeposit.bsr.hint')} inputMode="numeric" autoComplete="off" />
        <SelectField name="accountId" label={t('books.tdsDeposit.account')} placeholder={t('books.tdsDeposit.account.pick')}
          options={banks.map((a) => ({ value: a.id, label: a.name }))} />
        <SubmitButton>{t('books.tdsDeposit.save')}</SubmitButton>
      </Form>
    );
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>{t('books.tdsDeposit.record')}</h2>
      {body}
    </section>
  );
}
