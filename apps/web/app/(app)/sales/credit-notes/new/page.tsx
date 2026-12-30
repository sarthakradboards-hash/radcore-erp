'use client';
// A new credit note (RAD-125): a draft against a posted invoice, which gets its number only when it is approved and posted.
// From an invoice's Credit note button (RAD-246), that invoice's lines, read afresh, start the form; from an opening
// invoice's (RAD-166), its rate lines with something left, by value only.
import { PageState } from '../../../../../components/ui/page-state.tsx';
import { getOpeningDocument } from '@radcore/lib-accounts/contract';
import { createCreditNote, getInvoice, listCreditNotes } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { Missing } from '../../../../../components/ui/record/record.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { CreditNoteForm } from '../credit-note-form.tsx';
import { creditLines, NEW_CREDIT, openingLines } from '../credit-values.ts';

export default function NewCreditNotePage() {
  const router = useRouter();
  const mayWrite = useMe().permissions.includes('credit_notes:write');
  const create = useApiMutation(createCreditNote, { invalidates: [listCreditNotes] });
  const invoiceId = useSearchParams().get('invoiceId') ?? '';
  const invoice = useApiQuery(getInvoice, { id: invoiceId }, { enabled: invoiceId !== '' });
  const openingId = useSearchParams().get('openingInvoiceId') ?? '';
  const opening = useApiQuery(getOpeningDocument, { type: 'invoice', id: openingId }, { enabled: openingId !== '' });
  const from = openingId === '' ? invoice : opening;
  const initial = opening.data !== undefined ? { ...NEW_CREDIT, invoiceId: openingId, lines: openingLines(opening.data) }
    : invoice.data === undefined ? NEW_CREDIT : { ...NEW_CREDIT, invoiceId, lines: creditLines(invoice.data) };
  // A reader would get the form and a 403 on saving, so they get the refusal instead (e2e-playwright on #298).
  if (!mayWrite) return <PageState title={t('state.noAccess')} action={<p><Link href="/sales/credit-notes">{t('sales.back')}</Link></p>}><p>{t('sales.credit.err.forbidden')}</p></PageState>;
  // Only when nothing was read: a failed background refresh must not wipe a half-filled note.
  if (from.data === undefined && from.error !== null) return <Missing back={<p><Link href="/sales/credit-notes">{t('sales.back')}</Link></p>} text={t('sales.credit.invoice.failed')} error={from.error} retry={from.refetch} />;
  return (
    <>
      <h1 id="new-credit">{t('sales.credit.new.title')}</h1>
      {(invoiceId !== '' || openingId !== '') && !from.isFetchedAfterMount ? <p>{t('loading')}</p>
        : initial.lines.length === 0 && openingId !== '' ? <p>{t('sales.credit.opening.nothing')}</p> : <CreditNoteForm labelledBy="new-credit" initial={initial} submit={t('sales.credit.save')}
        against={opening.data === undefined ? undefined : t('sales.credit.opening.against', { number: opening.data.number, party: opening.data.partyName })}
        onSubmit={async (v) => {
          const { id } = await create.submit(v);
          later(t('sales.credit.saved'));
          router.push(`/sales/credit-notes/${id}`);
        }} />}
    </>
  );
}
