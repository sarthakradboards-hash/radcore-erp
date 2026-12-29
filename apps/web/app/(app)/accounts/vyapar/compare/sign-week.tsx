'use client';
// The owner's signature on a week (RAD-170 on RAD-167's #775), under migration:approve with cost:read.
import { getDayContract, listDaysContract, signWeekContract } from '@radcore/lib-accounts/contract';
import { formatDate, indiaDate } from '@radcore/lib-common';
import { useState } from 'react';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { TextField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { lastWeek, SIGN_MESSAGES, weekSchema } from './compare-values.ts';

export function SignWeek() {
  const [open, setOpen] = useState(false);
  const sign = useApiMutation(signWeekContract, { invalidates: [listDaysContract, getDayContract] });
  return (
    <div className="kit-actions">
      <button type="button" className="kit-button" onClick={() => setOpen(true)}>{t('books.compare.sign')}</button>
      <FormDialog open={open} onOpenChange={setOpen} title={t('books.compare.sign')} description={t('books.compare.sign.body')}
        schema={weekSchema} messages={SIGN_MESSAGES} defaultValues={{ weekStart: lastWeek(indiaDate(new Date())) }}
        cancel={t('admin.cancel')} action={t('books.compare.sign.action')}
        onSubmit={async (input) => {
          const { signed } = await sign.submit(input);
          setOpen(false);
          later(t('books.compare.sign.done', { days: signed.map(formatDate).join(', ') }));
        }}>
        <TextField name="weekStart" type="date" label={t('books.compare.sign.week')} />
      </FormDialog>
    </div>
  );
}
