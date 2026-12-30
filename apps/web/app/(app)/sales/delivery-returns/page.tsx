'use client';
// Delivery returns (RAD-125 on RAD-112's contracts): goods that came back from a customer before they were invoiced, newest
// first, a page at a time and filtered by status. deliveries:write writes a new one from a posted delivery; a draft is edited,
// posted or deleted from its page.
import { formatDate } from '@radcore/lib-common';
import { listDeliveryReturns } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useState } from 'react';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { type ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { DocList } from '../../doc-list.tsx';
import { STATUSES, type ReturnRow } from '../deliveries/shared.tsx';
import { numberText } from '../shared.tsx';

type Show = (typeof STATUSES)[number] | 'all';

const columns: Column<ReturnRow>[] = [
  { id: 'number', header: t('sales.number'), cell: (r) => <Link href={`/sales/delivery-returns/${r.id}`}>{numberText(r.number)}</Link> },
  { id: 'party', header: t('sales.party'), cell: (r) => r.partyName },
  { id: 'date', header: t('sales.date'), cell: (r) => formatDate(r.businessDate) },
  { id: 'status', header: t('sales.status'), cell: (r) => t(`sales.return.status.${r.status}`) },
];

export default function DeliveryReturnsPage() {
  const [show, setShow] = useState<Show>('all');
  const [filter, setFilter] = useState<ListFilterValue>({});
  const list = useApiList(listDeliveryReturns, { filter: { ...(show === 'all' ? {} : { status: show }), ...filter } });
  return (
    <DocList title={t('sales.returns.title')} intro={t('sales.returns.intro')} label={t('sales.status')}
      show={show} onShow={setShow} all={t('sales.all')} statuses={STATUSES} name={(s) => t(`sales.return.status.${s}`)}
      add={{ may: 'deliveries:write', href: '/sales/delivery-returns/new', label: t('sales.returns.new') }}
      onFilter={setFilter} list={list} columns={columns} empty={t('sales.returns.empty')} />
  );
}
