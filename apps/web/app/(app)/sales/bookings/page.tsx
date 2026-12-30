'use client';
// Vehicle bookings (RAD-127 on RAD-117's contracts): newest first, a page at a time, filtered by status, or to the delivered ones
// whose checklist isn't complete. bookings:write writes a new one.
import { formatDate } from '@radcore/lib-common';
import { listBookings } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useState } from 'react';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { type ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { DocList } from '../../doc-list.tsx';
import { numberText } from '../shared.tsx';
import { BOOKING_STATUSES, type BookingRow } from './shared.ts';

type Show = (typeof BOOKING_STATUSES)[number] | 'all' | 'checklist';

const columns: Column<BookingRow>[] = [
  { id: 'number', header: t('sales.number'), cell: (r) => <Link href={`/sales/bookings/${r.id}`}>{numberText(r.number)}</Link> },
  { id: 'party', header: t('sales.party'), cell: (r) => r.partyName },
  { id: 'model', header: t('sales.booking.col.model'), cell: (r) => `${r.name} (${r.sku})` },
  { id: 'unit', header: t('sales.booking.col.unit'), cell: (r) => r.serialNo },
  { id: 'date', header: t('sales.date'), cell: (r) => formatDate(r.businessDate) },
  { id: 'status', header: t('sales.status'), cell: (r) => t(`sales.booking.status.${r.status}`) },
];

export default function BookingsPage() {
  const [show, setShow] = useState<Show>('all');
  const [filter, setFilter] = useState<ListFilterValue>({});
  const shown = show === 'all' ? {} : show === 'checklist' ? { checklist: 'incomplete' as const } : { status: show };
  const list = useApiList(listBookings, { filter: { ...shown, ...filter } });
  return (
    <DocList title={t('sales.bookings.title')} intro={t('sales.bookings.intro')} label={t('sales.status')}
      show={show} onShow={setShow} all={t('sales.all')} statuses={BOOKING_STATUSES} name={(s) => t(`sales.booking.status.${s}`)}
      more={[{ value: 'checklist', label: t('sales.bookings.checklist') }]}
      add={{ may: 'bookings:write', href: '/sales/bookings/new', label: t('sales.bookings.new') }}
      onFilter={setFilter} list={list} columns={columns} empty={t('sales.bookings.empty')} />
  );
}
