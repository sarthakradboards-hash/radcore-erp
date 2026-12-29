'use client';
// Stock transfers (RAD-144 on RAD-141's contracts): newest first, a page at a time, searched and filtered on the server. stock:move starts one.
import { formatDate } from '@radcore/lib-common';
import { listStockTransfers } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import type { ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { DocList } from '../../doc-list.tsx';
import { numberText, statusName, type DocStatus } from '../shared.tsx';

type Row = z.output<typeof listStockTransfers.output>['items'][number];
type Show = DocStatus | 'all';
const columns: Column<Row>[] = [
  { id: 'number', header: t('stock.col.number'), cell: (r) => <Link href={`/stock/transfers/${r.id}`}>{numberText(r.number)}</Link> },
  { id: 'from', header: t('stock.transfer.from'), cell: (r) => r.fromName },
  { id: 'to', header: t('stock.transfer.to'), cell: (r) => r.toName },
  { id: 'date', header: t('stock.col.date'), cell: (r) => formatDate(r.businessDate) },
  { id: 'status', header: t('stock.col.status'), cell: (r) => statusName(r.status) },
];

export default function StockTransfersPage() {
  const [show, setShow] = useState<Show>('all');
  const [filter, setFilter] = useState<ListFilterValue>({});
  const list = useApiList(listStockTransfers, { filter: { ...(show === 'all' ? {} : { status: show }), ...filter } });
  return (
    <DocList title={t('stock.transfers.title')} intro={t('stock.transfers.intro')} label={t('stock.status')}
      show={show} onShow={setShow} all={t('stock.all')} statuses={['draft', 'posted', 'cancelled'] as const} name={statusName}
      add={{ may: 'stock:move', href: '/stock/transfers/new', label: t('stock.transfers.new') }}
      onFilter={setFilter} searchLabel={t('stock.filter.search')} list={list} columns={columns} empty={t('stock.transfers.empty')} />
  );
}
