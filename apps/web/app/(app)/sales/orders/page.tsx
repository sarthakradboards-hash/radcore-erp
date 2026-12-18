'use client';
// Orders (RAD-125 on RAD-112's contracts): what customers have ordered, newest first, a page at a time and filtered by
// status. sales:write starts a new one; its page confirms it, closes it, or cancels it.
import { formatDate, formatMoney, SALES_ORDER_STATUSES } from '@radcore/lib-common';
import { listOrders } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useState } from 'react';
import { useShowFromUrl } from '../../show-from-url.ts';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { type ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { DocList } from '../../doc-list.tsx';
import { numberText, type OrderRow } from '../shared.tsx';
import { useStatusCounts } from '../status-counts.tsx';

type Show = (typeof SALES_ORDER_STATUSES)[number] | 'all';

const columns: Column<OrderRow>[] = [
  { id: 'number', header: t('sales.number'), cell: (o) => <Link href={`/sales/orders/${o.id}`}>{numberText(o.number)}</Link> },
  { id: 'party', header: t('sales.party'), cell: (o) => o.partyName },
  { id: 'date', header: t('sales.date'), cell: (o) => formatDate(o.businessDate) },
  { id: 'total', header: t('sales.col.total'), numeric: true, total: (o) => o.total, cell: (o) => (o.total === null ? '' : formatMoney(o.total)) },
  { id: 'status', header: t('sales.status'), cell: (o) => t(`sales.order.status.${o.status}`) },
];

export default function OrdersPage() {
  const [show, setShow] = useState<Show>(useShowFromUrl(SALES_ORDER_STATUSES));
  const counts = useStatusCounts('order');
  const [filter, setFilter] = useState<ListFilterValue>({});
  const list = useApiList(listOrders, { filter: { ...(show === 'all' ? {} : { status: show }), ...filter } });
  return (
    <DocList title={t('sales.orders.title')} intro={t('sales.orders.intro')} label={t('sales.status')}
      show={show} onShow={setShow} all={t('sales.all')} statuses={SALES_ORDER_STATUSES} name={(s) => t(`sales.order.status.${s}`)}
      add={{ may: 'sales:write', href: '/sales/orders/new', label: t('sales.orders.new') }}
      counts={counts} onFilter={setFilter} list={list} columns={columns} empty={t('sales.orders.empty')} />
  );
}
