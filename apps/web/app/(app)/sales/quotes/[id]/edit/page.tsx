'use client';
// Editing a draft quote (RAD-125): it is rewritten whole. A quote that has been sent is no longer edited.
import { Missing } from '../../../../../../components/ui/record/record.tsx';
import { getQuote, listQuotes, updateQuote } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../../components/ui/page-router.ts';
import { NotEditable } from '../../../not-editable.tsx';
import { later } from '../../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { asPrice, asWritten } from '../../../../admin/decimal.ts';
import { DocumentForm, rowsOf } from '../../../document-form.tsx';
import { useCrumb } from '../../../../../../components/shell/crumb.ts';
import { MaySave } from '../../../../may-save.tsx';

export default function EditQuotePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const q = useApiQuery(getQuote, { id });
  useCrumb(q.data === undefined ? null : q.data.number ?? t('sales.draft'));
  const update = useApiMutation(updateQuote, { invalidates: [getQuote, listQuotes] });
  const quote = q.data;
  const back = <p><Link href={`/sales/quotes/${id}`}>{t('sales.back')}</Link></p>;
  // A failed re-read keeps the form and what was typed in it: only a first read that fails replaces it.
  if (q.data === undefined && q.error !== null) return <Missing back={back} text={t('sales.missing')} error={q.error} retry={q.refetch} />;
  if (quote === undefined) return <p>{t('loading')}</p>;
  if (quote.status !== 'draft') return <NotEditable href={`/sales/quotes/${id}`} status={quote.status} />;
  return (
    <MaySave by={updateQuote}>
      {back}
      <h1 id="edit-quote">{t('sales.quote.edit.title')}</h1>
      <DocumentForm labelledBy="edit-quote" quote submit={t('sales.quote.save')} party={{ id: quote.partyId, name: quote.partyName }}
        initial={{ partyId: quote.partyId, businessDate: quote.businessDate, validUntil: quote.validUntil ?? '', notes: quote.notes ?? '',
          lines: rowsOf(quote.lines.map((l) => ({ itemId: l.itemId, qty: asWritten(l.qty), rate: asPrice(l.rate), discountPercent: asWritten(l.discountPercent) })), quote.texts) }}
        onSubmit={async (v) => {
          await update.submit({ id, ...v });
          later(t('sales.quote.saved'));
          router.push(`/sales/quotes/${id}`);
        }} />
    </MaySave>
  );
}
