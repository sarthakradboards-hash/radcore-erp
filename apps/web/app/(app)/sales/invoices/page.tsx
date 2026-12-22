'use client';
// Invoices (RAD-125 on RAD-113's contracts): what has been billed, newest first, a page at a time and filtered by status.
// invoices:write starts a new one; its page posts it, or cancels a posted one.
import { formatDate, formatMoney } from '@radcore/lib-common';
import { listInvoices } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useShowFromUrl } from '../../show-from-url.ts';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { type ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { DocList } from '../../doc-list.tsx';
import { numberText } from '../shared.tsx';
import { INVOICE_STATUSES, type InvoiceRow } from './shared.ts';
import { PaymentBadge, PaymentFilter, type PaymentShow } from '../../payment-status.tsx';

type Show = (typeof INVOICE_STATUSES)[number] | 'all';

const columns: Column<InvoiceRow>[] = [
  { id: 'number', header: t('sales.number'), cell: (i) => <Link href={`/sales/invoices/${i.id}`}>{numberText(i.number)}</Link> },
  { id: 'party', header: t('sales.party'), cell: (i) => i.partyName },
  { id: 'date', header: t('sales.date'), cell: (i) => formatDate(i.businessDate) },
  { id: 'total', header: t('sales.invoice.col.total'), numeric: true, total: (i) => i.total, cell: (i) => formatMoney(i.total) },
  { id: 'status', header: t('sales.status'), cell: (i) => t(`sales.invoice.status.${i.status}`) },
  { id: 'payment', header: t('books.pay.paid.label'), cell: (i) => (i.paymentStatus === null ? '' : <PaymentBadge status={i.paymentStatus} />) },
];

export default function InvoicesPage() {
  const [show, setShow] = useState<Show>(useShowFromUrl(INVOICE_STATUSES));
  const [filter, setFilter] = useState<ListFilterValue>({});
  const [paid, setPaid] = useState<PaymentShow>('all');
  // From an order's Invoices button.
  const orderId = useSearchParams().get('orderId') ?? undefined;
  const list = useApiList(listInvoices, { filter: { ...(orderId === undefined ? {} : { orderId }), ...(show === 'all' ? {} : { status: show }),
    ...(paid === 'all' ? {} : { paymentStatus: paid }), ...filter } });
  return (
    <DocList title={t('sales.invoices.title')} intro={t(orderId === undefined ? 'sales.invoices.intro' : 'sales.invoices.intro.order')} label={t('sales.status')}
      show={show} onShow={setShow} all={t('sales.all')} statuses={INVOICE_STATUSES} name={(s) => t(`sales.invoice.status.${s}`)}
      add={{ may: 'invoices:write', href: '/sales/invoices/new', label: t('sales.invoices.new') }}
      tools={<PaymentFilter value={paid} onChange={setPaid} />} onFilter={setFilter} list={list} columns={columns}
      empty={paid === 'all' ? t('sales.invoices.empty') : t('kit.filter.none')} />
  );
}
