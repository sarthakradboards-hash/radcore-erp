'use client';
// Purchase orders (RAD-143 on RAD-136's contracts): newest first, a page at a time, filtered by status. purchasing:write
// starts a new one; its page places, changes, closes or cancels it.
import { formatDate, PURCHASE_ORDER_STATUSES } from '@radcore/lib-common';
import { listPurchaseOrders } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';
import { chooseInUrl, useShowFromUrl } from '../../show-from-url.ts';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { type ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { DocList } from '../../doc-list.tsx';
import { numberText, showCost, statusName } from '../shared.tsx';

type Row = z.output<typeof listPurchaseOrders.output>['items'][number];
type Show = (typeof PURCHASE_ORDER_STATUSES)[number] | 'all';

const columns: Column<Row>[] = [
  { id: 'number', header: t('purchases.col.number'), cell: (o) => <Link href={`/purchases/orders/${o.id}`}>{numberText(o.number)}</Link> },
  { id: 'supplier', header: t('purchases.col.supplier'), cell: (o) => o.supplierName },
  { id: 'date', header: t('purchases.col.date'), cell: (o) => formatDate(o.businessDate) },
  { id: 'expectedBy', header: t('purchases.col.expectedBy'), cell: (o) => (o.expectedBy === null ? '' : formatDate(o.expectedBy)) },
  { id: 'total', header: t('purchases.col.total'), numeric: true, total: (o) => o.total, cell: (o) => (o.total === null ? t('purchases.col.total.draft') : showCost(o.total)) },
  { id: 'status', header: t('purchases.col.status'),
    cell: (o) => (o.awaitingApproval ? t('purchases.status.awaiting') : statusName(o.status)) },
];

export default function PurchaseOrdersPage() {
  const show: Show = useShowFromUrl(PURCHASE_ORDER_STATUSES);
  const [filter, setFilter] = useState<ListFilterValue>({});
  const list = useApiList(listPurchaseOrders, { filter: { ...(show === 'all' ? {} : { status: show }), ...filter } });
  return (
    <DocList title={t('purchases.orders.title')} intro={t('purchases.orders.intro')} label={t('purchases.status')}
      show={show} onShow={(s) => chooseInUrl({ status: s })} all={t('purchases.all')} statuses={PURCHASE_ORDER_STATUSES} name={statusName}
      add={{ may: 'purchasing:write', href: '/purchases/orders/new', label: t('purchases.orders.new') }}
      onFilter={setFilter} list={list} columns={columns} empty={t('purchases.orders.empty')} />
  );
}
