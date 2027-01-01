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
  const { getValues, setValue } = useFormContext();
  useEffect(() => {
    if (owner) return undefined;
    // Only when the day differs: every setValue marks the form changed, which re-arms a saved form's Save.
    const today = () => { const day = indiaDate(new Date()); if (getValues('businessDate') !== day) setValue('businessDate', day); };
    today();
    // A form left open past midnight moves on with the day (D-089).
    const every = setInterval(today, 60_000);
    window.addEventListener('focus', today);
    return () => { clearInterval(every); window.removeEventListener('focus', today); };
  }, [owner, getValues, setValue]);
  return <TextField name="businessDate" label={label} type="date" readOnly={!owner} {...(owner ? {} : { hint: t('sales.invoice.date.today') })} />;
}
