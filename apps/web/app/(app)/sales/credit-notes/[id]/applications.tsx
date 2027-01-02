'use client';
// Where a posted credit note is applied (RAD-125 on RAD-114's contract and lib-accounts' credit applications): each application
// to an invoice, with its amount and date, and for someone holding payments:write a "Reverse" that undoes it whole, once, with a
// date and a reason. A note that is still applied can't be cancelled, so this is the way to free it. Whether it can be reversed
// (not already, the date, the period) is the server's to say; the screen words the refusal.
import { dateString, formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { reverseCreditApplicationContract } from '@radcore/lib-accounts/contract';
import { getCreditNote, getInvoice, listCreditNotes } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { TextAreaField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { Table } from '../../../../../components/ui/table/table.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { CREDIT_MESSAGES, type CreditNote } from '../shared.tsx';

type Application = CreditNote['applications'][number];

const schema = z.object({ businessDate: dateString(), reason: reverseCreditApplicationContract.input.shape.reason });
/** The reversal's own words for the date refusal (before the application), and the shared sales words for the rest. */
const MESSAGES: Partial<Record<string, string>> = {
  ...CREDIT_MESSAGES, date_before_source: t('sales.credit.apps.err.date'), already_reversed: t('sales.credit.apps.err.already'),
};

/** The dialog that reverses one application. */
function Reverse({ app, onClose }: { app: Application; onClose: () => void }) {
  const reverse = useApiMutation(reverseCreditApplicationContract, { invalidates: [getCreditNote, listCreditNotes, getInvoice] });
  return (
    <FormDialog onOpenChange={(open) => { if (!open) onClose(); }} title={t('sales.credit.apps.reverse.title', { number: app.documentNumber ?? '' })}
      description={t('sales.credit.apps.reverse.body', { amount: formatMoney(app.amount) })} schema={schema}
      defaultValues={{ businessDate: indiaDate(new Date()), reason: '' }} messages={MESSAGES} keep cancel={t('kit.reason.keep')}
      action={t('sales.credit.apps.reverse')} onSubmit={async (v) => {
        await reverse.submit({ id: app.id, ...v });
        onClose();
        later(t('sales.credit.apps.reversed'));
      }}>
      <TextField name="businessDate" label={t('sales.credit.apps.date')} type="date" />
      <TextAreaField name="reason" label={t('sales.reason')} />
    </FormDialog>
  );
}

/** `opening`: the note credits an invoice from Vyapar, whose page needs reports:read. */
export function Applications({ applications, opening, mayRead, refunded }: {
  applications: CreditNote['applications']; opening: boolean; mayRead: boolean; /** Said in place of "not applied". */ refunded?: string | undefined;
}) {
  const mayReverse = useMe().permissions.includes('payments:write');
  const [reversing, setReversing] = useState<Application | null>(null);
  if (applications.length === 0) return <p>{refunded ?? t('sales.credit.apps.none')}</p>;
  return (
    <>
      <Table caption={t('sales.credit.apps.title')} rows={applications} rowKey={(a) => a.id} stack columns={[
        { header: t('sales.credit.apps.invoice'), cell: (a) => (opening && !mayRead ? a.documentNumber ?? ''
          : <Link href={opening ? `/accounts/vyapar/documents/invoice/${a.documentId}` : `/sales/invoices/${a.documentId}`}>{a.documentNumber ?? t('sales.draft')}</Link>) },
        { header: t('sales.credit.apps.amount'), numeric: true, cell: (a) => formatMoney(a.amount) },
        { header: t('sales.credit.apps.date'), cell: (a) => formatDate(a.businessDate) },
        { header: t('sales.credit.apps.status'), cell: (a) => a.reversed ? t('sales.credit.apps.reversed.status') : t('sales.credit.apps.applied') },
        mayReverse && { header: t('sales.credit.apps.action'), cell: (a) => (
          a.reversed ? null : (
            <button type="button" className="kit-button" aria-label={t('sales.credit.apps.reverse.for', { number: a.documentNumber ?? '' })}
              onClick={() => setReversing(a)}>{t('sales.credit.apps.reverse')}</button>
          )
        ) },
      ]} />
      {reversing === null ? null : <Reverse app={reversing} onClose={() => setReversing(null)} />}
    </>
  );
}
