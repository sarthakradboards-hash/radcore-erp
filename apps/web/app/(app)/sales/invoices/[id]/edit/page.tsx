'use client';
// Editing a draft invoice (RAD-125): it is rewritten whole. A posted invoice is never edited. Its ship-to is its
// orders' (RAD-254), set by the service.
import { Missing } from '../../../../../../components/ui/record/record.tsx';
import { getInvoice, listInvoices, updateInvoice } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../../components/ui/page-router.ts';
import { NotEditable } from '../../../not-editable.tsx';
import { later } from '../../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { asPrice, asWritten } from '../../../../admin/decimal.ts';
import { InvoiceForm, invoiceRows } from '../../invoice-form.tsx';
import { useCrumb } from '../../../../../../components/shell/crumb.ts';
import { MaySave } from '../../../../may-save.tsx';

export default function EditInvoicePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const q = useApiQuery(getInvoice, { id });
  useCrumb(q.data === undefined ? null : q.data.number ?? t('sales.draft'));
  const update = useApiMutation(updateInvoice, { invalidates: [getInvoice, listInvoices] });
  const invoice = q.data;
  const back = <p><Link href={`/sales/invoices/${id}`}>{t('sales.back')}</Link></p>;
  // A failed re-read keeps the form and what was typed in it: only a first read that fails replaces it.
  if (q.data === undefined && q.error !== null) return <Missing back={back} text={t('sales.missing')} error={q.error} retry={q.refetch} />;
  if (invoice === undefined) return <p>{t('loading')}</p>;
  if (invoice.status !== 'draft') return <NotEditable href={`/sales/invoices/${id}`} status={invoice.status} />;
  return (
    <MaySave by={updateInvoice}>
      {back}
      <h1 id="edit-invoice">{t('sales.invoice.edit.title')}</h1>
      <InvoiceForm labelledBy="edit-invoice" submit={t('sales.invoice.save')} party={{ id: invoice.partyId, name: invoice.partyName }} agent={invoice.agent}
        initial={{ partyId: invoice.partyId, businessDate: invoice.businessDate, notes: invoice.notes ?? '', agentId: invoice.agent?.id ?? '',
          lines: invoiceRows(invoice.lines.map((l) => ({ deliveryLineId: l.deliveryLineId, itemId: l.itemId, label: `${l.name} (${l.sku})`, qty: asWritten(l.qty),
            rate: asPrice(l.rate), discountPercent: asWritten(l.discountPercent) })), invoice.texts) }}
        onSubmit={async (v) => {
          await update.submit({ id, ...v });
          later(t('sales.invoice.saved'));
          router.push(`/sales/invoices/${id}`);
        }} />
    </MaySave>
  );
}
