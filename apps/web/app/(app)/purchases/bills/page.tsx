'use client';
// Purchase bills (RAD-143 on RAD-138's contracts): newest first, a page at a time, filtered by status. A bill is the supplier's own
// invoice as entered here: its number and date are the supplier's, ours comes when it posts.
import { formatDate, PURCHASE_BILL_STATUSES } from '@radcore/lib-common';
import { listPurchaseBills } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import type { z } from 'zod';
import { chooseInUrl, useShowFromUrl } from '../../show-from-url.ts';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { type ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { DocList } from '../../doc-list.tsx';
import { showCost } from '../shared.tsx';
import { billStatusName, billNumberText } from './bill-shared.tsx';
import { PAYMENT_STATES, PaymentBadge, PaymentFilter, type PaymentShow } from '../../payment-status.tsx';

type Row = z.output<typeof listPurchaseBills.output>['items'][number];
type Show = Row['status'] | 'all';
const columns: Column<Row>[] = [
  { id: 'number', header: t('purchases.bill.col.number'), cell: (r) => <Link href={`/purchases/bills/${r.id}`}>{billNumberText(r.number)}</Link> },
  { id: 'supplier', header: t('purchases.order.supplier'), cell: (r) => r.supplierName },
  { id: 'invoice', header: t('purchases.bill.supplierInvoice'), cell: (r) => `${r.supplierInvoiceNumber}, ${formatDate(r.supplierInvoiceDate)}` },
  { id: 'date', header: t('purchases.bill.date'), cell: (r) => formatDate(r.businessDate) },
  { id: 'status', header: t('purchases.col.status'), cell: (r) => (r.awaitingApproval ? t('purchases.bill.awaitingShort') : billStatusName(r.status)) },
  { id: 'payment', header: t('books.pay.paid.label'), cell: (r) => (r.paymentStatus === null ? '' : <PaymentBadge status={r.paymentStatus} />) },
  { id: 'total', header: t('purchases.col.total'), numeric: true, total: (r) => r.total, cell: (r) => (r.total === null ? t('purchases.bill.totalPending') : showCost(r.total)) },
];

export default function PurchaseBillsPage() {
  const show: Show = useShowFromUrl(PURCHASE_BILL_STATUSES);
  const paid: PaymentShow = useShowFromUrl(PAYMENT_STATES, 'paid');
  const orderId = useSearchParams().get('orderId') ?? undefined;
  const [filter, setFilter] = useState<ListFilterValue>({});
  const list = useApiList(listPurchaseBills, { filter: { ...(orderId === undefined ? {} : { orderId }), ...(show === 'all' ? {} : { status: show }), ...(paid === 'all' ? {} : { paymentStatus: paid }), ...filter } });
  return (
    <DocList title={t('purchases.bills.title')} intro={t('purchases.bills.intro')} label={t('purchases.col.status')}
      show={show} onShow={(s) => chooseInUrl({ status: s })} all={t('purchases.bill.all')} statuses={['draft', 'posted', 'cancelled'] as const} name={billStatusName}
      add={{ may: 'bills:write', href: '/purchases/bills/new', label: t('purchases.bill.new') }}
      tools={<PaymentFilter value={paid} onChange={(p) => chooseInUrl({ paid: p })} />} narrowed={paid !== 'all'} onUnnarrow={() => chooseInUrl({ paid: undefined })} onFilter={setFilter} searchLabel={t('purchases.bill.filter.search')} list={list} columns={columns}
      empty={t('purchases.bills.empty')} />
  );
}
