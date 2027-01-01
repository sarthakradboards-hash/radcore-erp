'use client';
// Invoices (RAD-125 on RAD-113's contracts): what has been billed, newest first, a page at a time and filtered by status.
// invoices:write starts a new one; its page posts it, or cancels a posted one.
import { formatDate } from '@radcore/lib-common';
import { listInvoices } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { chooseInUrl, useListFilter, useShowFromUrl } from '../../show-from-url.ts';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { DocList } from '../../doc-list.tsx';
import { numberText } from '../shared.tsx';
import { QUICK_BILL_NEEDS } from '../quick-bill/shared.ts';
import { CreditedBadge } from './credited-badge.tsx';
import { listTotal, summed } from './list-total.tsx';
import { INVOICE_STATUSES, type InvoiceRow } from './shared.ts';
import { PAYMENT_STATES, PaymentBadge, PaymentFilter, type PaymentShow } from '../../payment-status.tsx';

type Show = (typeof INVOICE_STATUSES)[number] | 'all';

const columns: Column<InvoiceRow>[] = [
  { id: 'number', header: t('sales.number'), cell: (i) => <Link href={`/sales/invoices/${i.id}`}>{numberText(i.number)}</Link> },
  { id: 'party', header: t('sales.party'), cell: (i) => i.partyName },
  { id: 'date', minor: true, header: t('sales.date'), cell: (i) => formatDate(i.businessDate) },
  { id: 'total', header: t('sales.invoice.col.total'), numeric: true, total: summed, cell: listTotal },
  { id: 'status', minor: (i) => i.status === 'posted', header: t('sales.status'), cell: (i) => t(`sales.invoice.status.${i.status}`) },
  { id: 'payment', header: t('books.pay.paid.label'), cell: (i) => (i.paymentStatus === null ? '' : <><PaymentBadge status={i.paymentStatus} /> <CreditedBadge credited={i.credited} full={i.fullyCredited} /></>) },
];

export default function InvoicesPage() {
  const show: Show = useShowFromUrl(INVOICE_STATUSES);
  const paid: PaymentShow = useShowFromUrl(PAYMENT_STATES, 'paid');
  const { filter, dates, onFilter } = useListFilter();
  // From an order's Invoices button.
  const orderId = useSearchParams().get('orderId') ?? undefined;
  const list = useApiList(listInvoices, { filter: { ...(orderId === undefined ? {} : { orderId }), ...(show === 'all' ? {} : { status: show }),
    ...(paid === 'all' ? {} : { paymentStatus: paid }), ...filter } });
  const { permissions } = useMe();
  // New invoice with items needs the three keys (RAD-249); billing deliveries already posted needs invoices:write alone.
  const mayBill = QUICK_BILL_NEEDS.every((k) => permissions.includes(k));
  return (
    <DocList title={t('sales.invoices.title')} intro={t(orderId === undefined ? 'sales.invoices.intro' : 'sales.invoices.intro.order')} label={t('sales.status')}
      show={show} onShow={(s) => chooseInUrl({ status: s })} all={t('sales.all')} statuses={INVOICE_STATUSES} name={(s) => t(`sales.invoice.status.${s}`)}
      add={mayBill ? { may: 'invoices:write', href: '/sales/invoices/new-items', label: t('sales.invoices.new') } : undefined}
      tools={<PaymentFilter value={paid} onChange={(p) => chooseInUrl({ paid: p })} />} narrowed={paid !== 'all'} onUnnarrow={() => chooseInUrl({ paid: undefined })} onFilter={onFilter} dates={dates} list={list} columns={columns}
      empty={t('sales.invoices.empty')}
      actions={permissions.includes('invoices:write') ? <Link className="kit-button" href="/sales/invoices/new">{t('sales.invoice.new.title')}</Link> : null} />
  );
}
