'use client';
// "Register payment" on a posted invoice (RAD-222): a receipt from its customer, applied to it, in one dialog. What is due
// is read from the customer's statement. The receipt and its application are two saves; if the second is refused the
// receipt stands, so the screen names it and links to it, and nothing is recorded twice.
import { allocatePaymentContract, getPartyStatement, listPaymentsContract, recordPaymentContract } from '@radcore/lib-accounts/contract';
import { dec, indiaDate, looksLikeCardNumber, moneyString } from '@radcore/lib-common';
import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextField } from '../../../../components/ui/form/fields.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { ApiError } from '../../../../lib/api-client.ts';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { PAYMENT_MESSAGES } from '../../accounts/payments/payment-form.tsx';
import { useMoneyAccounts } from '../money-accounts.ts';
import type { Invoice } from './shared.ts';

const shape = recordPaymentContract.input.shape;
/** The payment screen's rules for these boxes: more than nothing, an account, never card digits. */
const paySchema = z.object({
  amount: z.string().trim().refine((a) => moneyString().safeParse(a).success && dec(a).gt(0), t('books.pay.err.amount')).pipe(shape.amount),
  accountId: z.string().min(1, t('books.pay.err.account')).pipe(shape.accountId),
  businessDate: shape.businessDate,
  reference: z.string().trim().refine((r) => !looksLikeCardNumber(r), t('books.pay.err.card.digits')),
});

function PaymentDialog({ due, onClose, onSubmit }: {
  due: string; onClose: () => void; onSubmit: (values: z.output<typeof paySchema>) => Promise<void>;
}) {
  const accounts = useMoneyAccounts();
  return (
    <FormDialog open onOpenChange={(isOpen) => { if (!isOpen) onClose(); }} title={t('sales.invoice.pay')} schema={paySchema}
      messages={PAYMENT_MESSAGES} defaultValues={{ amount: due, accountId: '', businessDate: indiaDate(new Date()), reference: '' }}
      description={t('sales.invoice.pay.over')}
      cancel={t('sales.cancel')} action={t('sales.invoice.pay')} onSubmit={onSubmit}>
      <TextField name="amount" label={t('sales.invoice.pay.amount')} inputMode="decimal" autoComplete="off" />
      <SelectField name="accountId" label={t('sales.invoice.pay.account')} placeholder={t('sales.invoice.pay.account.none')}
        options={Array.isArray(accounts) ? accounts : []} />
      <TextField name="businessDate" label={t('sales.invoice.pay.date')} type="date" />
      <TextField name="reference" label={t('sales.invoice.pay.reference')} autoComplete="off" />
    </FormDialog>
  );
}

export function useInvoicePayment(invoice: Invoice | undefined) {
  const { permissions } = useMe();
  const today = indiaDate(new Date());
  const mayRead = invoice?.status === 'posted' && permissions.includes('receivables:read');
  const statement = useApiQuery(getPartyStatement, { id: invoice?.partyId ?? '', from: today, to: today }, { enabled: mayRead });
  const record = useApiMutation(recordPaymentContract, { invalidates: [listPaymentsContract, getPartyStatement] });
  const allocate = useApiMutation(allocatePaymentContract, { invalidates: [listPaymentsContract, getPartyStatement] });
  const [open, setOpen] = useState(false);
  const [unapplied, setUnapplied] = useState<{ id: string; text: string } | null>(null);
  // The invoice a receipt was saved for but not (yet) applied to: its due is unchanged, so offering again would record the money twice.
  // shortcut: forgotten on reload; reading the customer's unapplied receipts would hold it, if that proves needed.
  const [held, setHeld] = useState('');

  // What is open on this invoice; a bill the statement no longer lists is paid.
  const due = !mayRead || statement.data === undefined ? null
    : statement.data.openBills.find((b) => b.table === 'invoices' && b.id === invoice.id)?.open ?? '0.00';
  const may = due !== null && dec(due).gt(0) && permissions.includes('payments:write') && permissions.includes('money_accounts:read');

  return {
    due,
    button: may && held !== invoice?.id ? <button type="button" className="kit-button kit-button-primary" onClick={() => setOpen(true)}>{t('sales.invoice.pay')}</button> : null,
    dialog: (
      <>
        {unapplied === null ? null : (
          <p role="alert" className="kit-form-alert">{unapplied.text} <Link href={`/accounts/payments/${unapplied.id}`}>{t('sales.invoice.pay.open')}</Link></p>
        )}
        {open && invoice !== undefined && due !== null ? (
          <PaymentDialog due={due} onClose={() => setOpen(false)} onSubmit={async (v) => {
            const { reference, ...values } = v;
            const receipt = await record.submit({ kind: 'receipt', partyId: invoice.partyId, ...values, ...(reference === '' ? {} : { reference }) });
            setOpen(false);
            setHeld(invoice.id);
            if (receipt.status !== 'posted') { later(t('sales.invoice.pay.waiting')); return; }
            const number = receipt.number ?? '';
            try {
              await allocate.submit({ id: receipt.id, businessDate: v.businessDate, lines: [
                { documentTable: 'invoices', documentId: invoice.id, amount: dec(v.amount).gt(due) ? due : v.amount },
              ] });
              setHeld('');
              later(t('sales.invoice.pay.done', { number }));
            } catch (e) {
              const why = e instanceof ApiError ? PAYMENT_MESSAGES[e.code] ?? e.message : t('error.title');
              setUnapplied({ id: receipt.id, text: t('sales.invoice.pay.unapplied', { number, why }) });
            }
          }} />
        ) : null}
      </>
    ),
  };
}
