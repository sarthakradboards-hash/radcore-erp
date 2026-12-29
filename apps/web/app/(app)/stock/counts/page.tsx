'use client';
// Stock counts (RAD-144 on RAD-141's contracts): newest first, a page at a time, searched and filtered on the server. stock:count starts one;
// its page sends it for approval.
import { formatDate, formatMoment } from '@radcore/lib-common';
import { listStockCounts } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import type { ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { DocList } from '../../doc-list.tsx';
import { numberText, statusName, type DocStatus } from '../shared.tsx';

type Row = z.output<typeof listStockCounts.output>['items'][number];
type Show = DocStatus | 'all';
const columns: Column<Row>[] = [
  { id: 'number', header: t('stock.col.number'), cell: (c) => <Link href={`/stock/counts/${c.id}`}>{numberText(c.number)}</Link> },
  { id: 'place', header: t('stock.col.place'), cell: (c) => c.locationName },
  { id: 'countedAt', header: t('stock.count.countedAt'), cell: (c) => formatMoment(c.countedAt) },
  { id: 'date', header: t('stock.col.date'), cell: (c) => formatDate(c.businessDate) },
  { id: 'status', header: t('stock.col.status'), cell: (c) => statusName(c.status) },
];

export default function StockCountsPage() {
  const [show, setShow] = useState<Show>('all');
  const [filter, setFilter] = useState<ListFilterValue>({});
  const list = useApiList(listStockCounts, { filter: { ...(show === 'all' ? {} : { status: show }), ...filter } });
  return (
    <DocList title={t('stock.counts.title')} intro={t('stock.counts.intro')} label={t('stock.status')}
      show={show} onShow={setShow} all={t('stock.all')} statuses={['draft', 'posted', 'cancelled'] as const} name={statusName}
      add={{ may: 'stock:count', href: '/stock/counts/new', label: t('stock.counts.new') }}
      onFilter={setFilter} searchLabel={t('stock.filter.search')} list={list} columns={columns} empty={t('stock.counts.empty')} />
  );
}
