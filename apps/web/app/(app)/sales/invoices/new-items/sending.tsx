// New invoice's own boxes (RAD-255, ADR-007 §9 and §11): handed over at the shop or sent to the customer, and then where to and by
// which courier; and a due date of the bill's own. The server says what the date may be and who may set it.
import { getParty } from '@radcore/lib-accounts/contract';
import { addDays, dateString, formatDate } from '@radcore/lib-common';
import type { RefObject } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { RadioField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import type { QuickBillInput } from '../../quick-bill/quick-bill-values.ts';
import { type ShipBoxes, ShipFields } from '../../ship-to.tsx';

export function Sending({ filledRef }: { filledRef: RefObject<ShipBoxes> }) {
  const { control } = useFormContext<QuickBillInput>();
  const mayExtend = useMe().permissions.includes('invoices:extend_due');
  const [handover, partyId, businessDate] = useWatch({ control, name: ['handover', 'partyId', 'businessDate'] });
  const days = useApiQuery(getParty, { id: partyId }, { enabled: partyId !== '' }).data?.creditDays ?? null;
  // A customer with no credit days of their own takes the standard ones, which only the server reads.
  const due = days === null || !dateString().safeParse(businessDate).success ? null : addDays(businessDate, days);
  return (
    <>
      <RadioField name="handover" label={t('sales.invoice.handover')} options={[
        { value: 'shop', label: t('sales.invoice.handover.shop') }, { value: 'sent', label: t('sales.invoice.handover.sent') },
      ]} />
      {handover === 'sent' ? (
        <>
          <ShipFields filledRef={filledRef} />
          <TextField name="courier.name" label={t('sales.invoice.courier')} autoComplete="off" />
          <TextField name="courier.trackingNumber" label={t('sales.invoice.tracking')} autoComplete="off" />
        </>
      ) : null}
      <TextField name="dueDate" type="date" label={t('sales.invoice.dueDate')}
        // Firefox marks a half-typed date as bad only once the box is left, so Enter leaves it first (RAD-269).
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          const box = e.currentTarget;
          box.blur();
          // Back at once: a refusal that marks no box would otherwise leave the keyboard nowhere. A marked one still takes it.
          box.focus();
          box.form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
        }}
        hint={[due === null ? t('sales.invoice.dueDate.hint') : t('sales.invoice.dueDate.hint.date', { date: formatDate(due) }),
          ...(mayExtend ? [] : [t('sales.invoice.dueDate.hint.permission')])].join(' ')} />
    </>
  );
}
