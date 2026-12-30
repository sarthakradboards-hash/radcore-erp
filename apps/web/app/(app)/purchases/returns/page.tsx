'use client';
// Supplier returns (RAD-143 on RAD-140's contracts): rejects sent back to their suppliers, newest first, with the debit note each
// one raised against what was billed.
import { formatDate } from '@radcore/lib-common';
import { listSupplierReturns } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { type ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { DocList } from '../../doc-list.tsx';
import { showCost } from '../shared.tsx';

type Row = z.output<typeof listSupplierReturns.output>['items'][number];
type Show = Row['status'] | 'all';
const statusName = (s: Row['status']) => t(`purchases.bill.status.${s}`);
const columns: Column<Row>[] = [
  { id: 'number', header: t('purchases.col.number'), cell: (r) => <Link href={`/purchases/returns/${r.id}`}>{r.number ?? t('purchases.bill.status.draft')}</Link> },
  { id: 'supplier', header: t('purchases.order.supplier'), cell: (r) => r.supplierName },
  { id: 'place', header: t('purchases.return.place'), cell: (r) => r.locationName },
  { id: 'date', header: t('purchases.col.date'), cell: (r) => formatDate(r.businessDate) },
  { id: 'status', header: t('purchases.col.status'), cell: (r) => statusName(r.status) },
  { id: 'debit', header: t('purchases.return.debitNote'), cell: (r) => (r.debitNoteNumber === null ? '' : r.debitNoteNumber) },
  { id: 'total', header: t('purchases.return.debitTotal'), numeric: true, total: (r) => r.debitTotal, cell: (r) => showCost(r.debitTotal) },
];

export default function SupplierReturnsPage() {
  const [show, setShow] = useState<Show>('all');
  const [filter, setFilter] = useState<ListFilterValue>({});
  const list = useApiList(listSupplierReturns, { filter: { ...(show === 'all' ? {} : { status: show }), ...filter } });
  return (
    <DocList title={t('purchases.returns.title')} intro={t('purchases.returns.intro')} label={t('purchases.col.status')}
      show={show} onShow={setShow} all={t('purchases.bill.all')} statuses={['draft', 'posted', 'cancelled'] as const} name={statusName}
      add={{ may: 'supplier_returns:write', href: '/purchases/returns/new', label: t('purchases.return.new') }}
      onFilter={setFilter} list={list} columns={columns} empty={t('purchases.returns.empty')} />
  );
}
