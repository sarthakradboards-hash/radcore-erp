'use client';
// An invoice's date (D-089): only the built-in Owner back-dates one, so for anyone else it is today's and locked, an old
// draft's too. The server refuses the rest.
import { indiaDate } from '@radcore/lib-common';
import { useEffect } from 'react';
import { useFormContext } from 'react-hook-form';
import { TextField } from '../../../components/ui/form/fields.tsx';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { t } from '../../../lib/i18n/index.ts';

export function InvoiceDate({ label }: { label: string }) {
  const owner = useMe().user.owner === true;
  const { setValue } = useFormContext();
  useEffect(() => {
    if (!owner) setValue('businessDate', indiaDate(new Date()));
  }, [owner, setValue]);
  return <TextField name="businessDate" label={label} type="date" readOnly={!owner} {...(owner ? {} : { hint: t('sales.invoice.date.today') })} />;
}
