'use client';
// Deliveries (RAD-125 on RAD-112's contracts): goods that went out against an order, newest first, a page at a time and
// filtered by status. deliveries:write writes a new one, naming the batches and serials the goods come from (#280's read of
// stock on hand); a draft is edited, posted or deleted from its page.
import { formatDate } from '@radcore/lib-common';
import { listDeliveries } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useState } from 'react';
import { chooseInUrl, useShowFromUrl } from '../../show-from-url.ts';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { type ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { DocList } from '../../doc-list.tsx';
import { numberText } from '../shared.tsx';
import { STATUSES, type DeliveryRow } from './shared.tsx';

type Show = (typeof STATUSES)[number] | 'all';

const columns: Column<DeliveryRow>[] = [
  { id: 'number', header: t('sales.number'), cell: (d) => <Link href={`/sales/deliveries/${d.id}`}>{numberText(d.number)}</Link> },
  { id: 'party', header: t('sales.party'), cell: (d) => d.partyName },
  { id: 'date', header: t('sales.date'), cell: (d) => formatDate(d.businessDate) },
  { id: 'status', header: t('sales.status'), cell: (d) => t(`sales.delivery.status.${d.status}`) },
];

export default function DeliveriesPage() {
  const show: Show = useShowFromUrl(STATUSES);
  const [filter, setFilter] = useState<ListFilterValue>({});
  const list = useApiList(listDeliveries, { filter: { ...(show === 'all' ? {} : { status: show }), ...filter } });
  return (
    <DocList title={t('sales.deliveries.title')} intro={t('sales.deliveries.intro')} label={t('sales.status')}
      show={show} onShow={(s) => chooseInUrl({ status: s })} all={t('sales.all')} statuses={STATUSES} name={(s) => t(`sales.delivery.status.${s}`)}
      add={{ may: 'deliveries:write', href: '/sales/deliveries/new', label: t('sales.deliveries.new') }}
      onFilter={setFilter} list={list} columns={columns} empty={t('sales.deliveries.empty')} />
  );
}
