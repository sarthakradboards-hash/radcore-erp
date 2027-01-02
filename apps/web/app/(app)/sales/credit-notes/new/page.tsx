'use client';
// A new credit note (RAD-125): a draft against a posted invoice, which gets its number only when it is approved and posted.
// From an invoice's Credit note button (RAD-246), that invoice's lines, read afresh, start the form; from its Return
// goods (`return=1`, D-037), every line comes back and what was paid is refunded; from an opening
// invoice's (RAD-166), its rate lines with something left, by value only.
import { getOpeningDocument } from '@radcore/lib-accounts/contract';
import { createCreditNote, getInvoice, listCreditNotes } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { Missing } from '../../../../../components/ui/record/record.tsx';
import { useApiList, useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { CreditNoteForm } from '../credit-note-form.tsx';
import { creditLines, NEW_CREDIT, openingLines, returnAll, wholeRefund } from '../credit-values.ts';
import { MayNotSave } from '../../../may-save.tsx';

export default function NewCreditNotePage() {
  const router = useRouter();
  const { permissions } = useMe();
  const mayWrite = permissions.includes('credit_notes:write');
  const create = useApiMutation(createCreditNote, { invalidates: [listCreditNotes] });
  const invoiceId = useSearchParams().get('invoiceId') ?? '';
  const invoice = useApiQuery(getInvoice, { id: invoiceId }, { enabled: invoiceId !== '' });
  const openingId = useSearchParams().get('openingInvoiceId') ?? '';
  const opening = useApiQuery(getOpeningDocument, { type: 'invoice', id: openingId }, { enabled: openingId !== '' });
  const returning = useSearchParams().get('return') === '1';
  const from = openingId === '' ? invoice : opening;
  // Anything already credited leaves less than the total to refund, so the form must know before it fills one in.
  const credited = useApiList(listCreditNotes, { filter: { invoiceId, status: 'posted' } }, { enabled: returning });
  const initial = opening.data !== undefined ? { ...NEW_CREDIT, invoiceId: openingId, lines: openingLines(opening.data) }
    : invoice.data === undefined ? NEW_CREDIT : !returning ? { ...NEW_CREDIT, invoiceId, lines: creditLines(invoice.data) }
    : returnAll(invoice.data);
  const refund = returning && invoice.data !== undefined ? wholeRefund(invoice.data, credited.items.length > 0 || credited.error !== null) : '';
  // A reader would get the form and a 403 on saving, so they get the refusal instead (e2e-playwright on #298).
  if (!mayWrite) return <MayNotSave action={<p><Link href="/sales/credit-notes">{t('sales.back')}</Link></p>} />;
  // Only when nothing was read: a failed background refresh must not wipe a half-filled note.
  if (from.data === undefined && from.error !== null) return <Missing back={<p><Link href="/sales/credit-notes">{t('sales.back')}</Link></p>} text={t('sales.credit.invoice.failed')} error={from.error} retry={from.refetch} />;
  return (
    <>
      <h1 id="new-credit">{t('sales.credit.new.title')}</h1>
      {((invoiceId !== '' || openingId !== '') && !from.isFetchedAfterMount) || (returning && !credited.isFetchedAfterMount) ? <p>{t('loading')}</p>
        : initial.lines.length === 0 && openingId !== '' ? <p>{t('sales.credit.opening.nothing')}</p> : <CreditNoteForm labelledBy="new-credit" initial={initial} refund={refund} submit={t('sales.credit.save')}
        cancel={openingId !== '' ? `/accounts/vyapar/documents/invoice/${openingId}` : invoiceId !== '' ? `/sales/invoices/${invoiceId}` : undefined}
        against={opening.data === undefined ? undefined : t('sales.credit.opening.against', { number: opening.data.number, party: opening.data.partyName })}
        onSubmit={async (v) => {
          const { id } = await create.submit(v);
          later(t('sales.credit.saved'));
          router.push(`/sales/credit-notes/${id}`);
        }} />}
    </>
  );
}
