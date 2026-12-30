'use client';
// Cancelling a GST payment recorded wrongly (RAD-169 on RAD-164's cancelGstPayment; ADR-010 §13), under payments:write:
// its entry is reversed on the day chosen, with a reason. The server refuses what the books don't allow.
import { dateString, indiaDate, reason } from '@radcore/lib-common';
import { cancelGstPayment, listGstPayments } from '@radcore/lib-accounts/contract';
import { z } from 'zod';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { TextAreaField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { announce } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { CANCEL_MESSAGES } from './payment-values.ts';

const cancelSchema = z.object({ businessDate: dateString(), reason: reason() });

export function CancelDialog({ id, number, onClose, onCancelled }: { id: string; number: string; onClose: () => void; onCancelled: () => void }) {
  const cancel = useApiMutation(cancelGstPayment, { invalidates: [listGstPayments] });
  return (
    <FormDialog onOpenChange={(open) => { if (!open) onClose(); }} title={t('gst.pay.cancel.title', { number })}
      description={t('gst.pay.cancel.body')} schema={cancelSchema} defaultValues={{ businessDate: indiaDate(new Date()), reason: '' }}
      messages={CANCEL_MESSAGES} cancel={t('gst.pay.cancel.keep')} keep action={t('gst.pay.cancel.submit')} onSubmit={async (v) => {
        await cancel.submit({ id, ...v });
        onClose();
        setTimeout(() => { onCancelled(); announce(t('gst.pay.cancel.done', { number })); }, 0);
      }}>
      <TextField name="businessDate" label={t('gst.pay.cancel.date')} type="date" />
      <TextAreaField name="reason" label={t('gst.pay.cancel.reason')} />
    </FormDialog>
  );
}
