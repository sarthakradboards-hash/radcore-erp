'use client';
// A GST return's month (RAD-169): in the address (?month=YYYY-MM), starting on last month. Every return takes the same input.
import { indiaDate } from '@radcore/lib-common';
import { getGstr1 } from '@radcore/lib-gst/contract';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';
import { useFormContext } from 'react-hook-form';
import { TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { useMonthHint } from '../../../../components/ui/form/month-hint.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { lastMonth } from './gstr1/gstr1-rows.ts';

/** The month in the address, or last month when it has none or a bad one. */
export function useReturnMonth(): string {
  const asked = useSearchParams().get('month');
  return asked !== null && getGstr1.input.safeParse({ month: asked }).success ? asked : lastMonth(indiaDate(new Date()));
}

/** Keeps the box on the address's month (the menu link, Back). A `key` on the Form would remount it and drop focus. */
function FollowMonth({ month }: { month: string }) {
  const { reset } = useFormContext();
  useEffect(() => reset({ month }), [reset, month]);
  return null;
}

export function MonthForm({ month }: { month: string }) {
  const router = useRouter();
  const hint = useMonthHint(t('gst.month.hint'));
  return (
    <Form schema={getGstr1.input} saved={false} filter defaultValues={{ month }}
      onSubmit={async (v) => { router.replace(`?month=${v.month}`); }}>
      <FollowMonth month={month} />
      <TextField name="month" label={t('gst.month')} hint={hint} type="month" />
      <SubmitButton>{t('gst.show')}</SubmitButton>
    </Form>
  );
}
