'use client';
// What can be done to a payment (RAD-126 on RAD-116's routes, payments:write, which needs the second factor): cancel it (a mirror
// entry on a date, with a reason; refused while it is applied or refunded), refund a receipt (money back to the customer against it,
// within what is left), and undo one application to a bill. Whether each is allowed, the period, and the amounts are the server's to
// say; the screen words the refusals.
import { dateString, indiaDate } from '@radcore/lib-common';
import {
  cancelPaymentContract, getPaymentContract, listPaymentsContract, recordPaymentContract, reverseAllocationContract,
  reverseCreditApplicationContract,
} from '@radcore/lib-accounts/contract';
import { z } from 'zod';
import { Dialog } from '../../../../../components/ui/dialog/dialog.tsx';
import { FormActions, FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextAreaField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form } from '../../../../../components/ui/form/form.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { useMoneyAccounts } from '../../../sales/money-accounts.ts';
import { PAYMENT_MESSAGES } from '../payment-form.tsx';
import { refundSchema } from '../payment-values.ts';

const refresh = [getPaymentContract, listPaymentsContract] as const;
// Cancelling words the not-posted refusal as a cancel's: the shared wording is about applying a receipt.
const CANCEL_MESSAGES = { ...PAYMENT_MESSAGES, not_posted: t('books.pay.err.cancel.not_posted') };
const dateAndReason = (reason: z.ZodType<string>) => z.object({ businessDate: dateString(), reason });

export function CancelPayment({ id, onClose }: { id: string; onClose: () => void }) {
  const cancel = useApiMutation(cancelPaymentContract, { invalidates: refresh });
  return (
    <FormDialog onOpenChange={(open) => { if (!open) onClose(); }} title={t('books.pay.cancel.title')} description={t('books.pay.cancel.body')}
      schema={dateAndReason(cancelPaymentContract.input.shape.reason)} defaultValues={{ businessDate: indiaDate(new Date()), reason: '' }}
      messages={CANCEL_MESSAGES} cancel={t('books.pay.close')} action={t('books.pay.cancel')}
      onSubmit={async (v) => { await cancel.submit({ id, ...v }); onClose(); later(t('books.pay.cancelled')); }}>
      <TextField name="businessDate" label={t('books.pay.cancel.date')} type="date" />
      <TextAreaField name="reason" label={t('books.pay.cancel.reason')} />
    </FormDialog>
  );
}

/** Undoes one application, of a payment or (given its contract, RAD-275) of a supplier's credit: both take a date and a reason. */
export function ReverseApplication({ allocationId, onClose, contract = reverseAllocationContract, invalidates = refresh,
  body = t('books.pay.alloc.reverse.body'), messages = PAYMENT_MESSAGES, after }: { allocationId: string; onClose: () => void; body?: string;
  /** `after` runs once it is undone, not on a close without it. */
  messages?: Partial<Record<string, string>>; after?: () => void;
  contract?: typeof reverseAllocationContract | typeof reverseCreditApplicationContract; invalidates?: NonNullable<Parameters<typeof useApiMutation>[1]>['invalidates'] }) {
  const reverse = useApiMutation(contract as typeof reverseAllocationContract, { invalidates });
  return (
    <FormDialog onOpenChange={(open) => { if (!open) onClose(); }} title={t('books.pay.alloc.reverse.title')}
      description={body} schema={dateAndReason(reverseAllocationContract.input.shape.reason)}
      defaultValues={{ businessDate: indiaDate(new Date()), reason: '' }} messages={messages} cancel={t('books.pay.close')}
      action={t('books.pay.alloc.reverse.save')}
      onSubmit={async (v) => { await reverse.submit({ id: allocationId, ...v }); onClose(); later(t('books.pay.alloc.reversed')); after?.(); }}>
      <TextField name="businessDate" label={t('books.pay.alloc.reverse.date')} type="date" />
      <TextAreaField name="reason" label={t('books.pay.cancel.reason')} />
    </FormDialog>
  );
}

export function RefundReceipt({ receipt, onClose }: { receipt: { id: string; number: string; partyId: string }; onClose: () => void }) {
  const record = useApiMutation(recordPaymentContract, { invalidates: refresh });
  const accounts = useMoneyAccounts();
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} title={t('books.pay.refund.title', { number: receipt.number })} description={t('books.pay.refund.body')}>
      {accounts === 'hidden' ? <p>{t('books.pay.account.hidden')}</p> : (
        <Form schema={refundSchema} saved={false} messages={PAYMENT_MESSAGES}
          defaultValues={{ businessDate: indiaDate(new Date()), amount: '', accountId: '', reference: '' }}
          onSubmit={async (v) => {
            const done = await record.submit({ kind: 'refund', partyId: receipt.partyId, refundOf: receipt.id, ...v });
            onClose();
            later(done.status === 'posted' ? t('books.pay.refund.done') : t('books.pay.refund.waiting'));
          }}>
          <TextField name="businessDate" label={t('books.pay.date')} type="date" />
          <TextField name="amount" label={t('books.pay.amount')} inputMode="decimal" autoComplete="off" />
          <SelectField name="accountId" label={t('books.pay.account')} placeholder={t('books.pay.account.none')} options={accounts ?? []} />
          <TextField name="reference" label={t('books.pay.reference')} hint={t('books.pay.reference.hint')} autoComplete="off" />
          <FormActions cancel={t('books.pay.close')} submit={t('books.pay.refund.save')} />
        </Form>
      )}
    </Dialog>
  );
}
