'use client';
// Deliveries (RAD-125 on RAD-112's contracts): goods that went out against an order, newest first, a page at a time and
// filtered by status. deliveries:write writes a new one, naming the batches and serials the goods come from (#280's read of
// stock on hand); a draft is edited, posted or deleted from its page.
import { formatDate, formatMoney } from '@radcore/lib-common';
import { listDeliveries, listToInvoice } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import type { z } from 'zod';
import { useState } from 'react';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { chooseInUrl, useShowFromUrl } from '../../show-from-url.ts';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { type ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { DocList } from '../../doc-list.tsx';
import { numberText } from '../shared.tsx';
import { STATUSES, type DeliveryRow } from './shared.tsx';

type Show = (typeof STATUSES)[number] | 'to_invoice' | 'all';
type Waiting = z.output<typeof listToInvoice.output>['items'][number];

const columns: Column<DeliveryRow>[] = [
  { id: 'number', header: t('sales.number'), cell: (d) => <Link href={`/sales/deliveries/${d.id}`}>{numberText(d.number)}</Link> },
  { id: 'party', header: t('sales.party'), cell: (d) => d.partyName },
  { id: 'date', header: t('sales.date'), cell: (d) => formatDate(d.businessDate) },
  { id: 'status', header: t('sales.status'), cell: (d) => t(`sales.delivery.status.${d.status}`) },
];

const waitingColumns: Column<Waiting>[] = [
  { id: 'number', header: t('sales.number'), cell: (d) => <Link href={`/sales/deliveries/${d.id}`}>{d.number}</Link> },
  { id: 'party', header: t('sales.party'), cell: (d) => d.partyName },
  { id: 'date', header: t('sales.date'), cell: (d) => formatDate(d.businessDate) },
  { id: 'toInvoice', header: t('sales.delivery.toInvoice'), numeric: true, cell: (d) => formatMoney(d.toInvoice) },
];

export default function DeliveriesPage() {
  const mayInvoice = useMe().permissions.includes('invoices:write');
  const show: Show = useShowFromUrl(mayInvoice ? [...STATUSES, 'to_invoice'] as const : STATUSES);
  const [filter, setFilter] = useState<ListFilterValue>({});
  const waitingShown = show === 'to_invoice';
  const list = useApiList(listDeliveries, { filter: { ...(show === 'all' || show === 'to_invoice' ? {} : { status: show }), ...filter } },
    { enabled: !waitingShown });
  const waiting = useApiList(listToInvoice, { filter }, { enabled: waitingShown });
  const head = {
    title: t('sales.deliveries.title'), intro: t(waitingShown ? 'sales.deliveries.toInvoiceIntro' : 'sales.deliveries.intro'), label: t('sales.status'), show,
    onShow: (s: Show) => chooseInUrl({ status: s }), all: t('sales.all'), statuses: STATUSES,
    name: (s: (typeof STATUSES)[number]) => t(`sales.delivery.status.${s}`),
    more: mayInvoice ? [{ value: 'to_invoice' as const, label: t('sales.delivery.toInvoice') }] : [],
    add: { may: 'deliveries:write', href: '/sales/deliveries/new', label: t('sales.deliveries.new') }, onFilter: setFilter,
  };
  return waitingShown
    ? <DocList<Waiting, Show, (typeof STATUSES)[number]> {...head} list={waiting} columns={waitingColumns} empty={t('sales.deliveries.invoiced')} />
    : <DocList<DeliveryRow, Show, (typeof STATUSES)[number]> {...head} list={list} columns={columns} empty={t('sales.deliveries.empty')} />;
}
