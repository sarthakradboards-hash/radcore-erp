'use client';
// Goods receipts (RAD-143 on RAD-137's contracts): arrivals against placed purchase orders, newest first, a page at a time and
// filtered by status. inward:write records an arrival; inward:qc does QC and posting from the receipt's page.
import { formatDate, formatMoney } from '@radcore/lib-common';
import { listGoodsReceipts } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { DocList } from '../../doc-list.tsx';
import { RECEIPT_STATUSES, receiptNumber, type ReceiptRow } from './shared.tsx';

type Show = (typeof RECEIPT_STATUSES)[number] | 'all';

const columns: Column<ReceiptRow>[] = [
  { id: 'number', header: t('inward.col.number'), cell: (r) => <Link href={`/purchases/receipts/${r.id}`}>{receiptNumber(r.number)}</Link> },
  { id: 'order', header: t('inward.col.order'), cell: (r) => r.orderNumber ?? '' },
  { id: 'supplier', header: t('inward.col.supplier'), cell: (r) => r.supplierName },
  { id: 'date', header: t('inward.col.date'), cell: (r) => formatDate(r.businessDate) },
  { id: 'value', header: t('inward.col.value'), cell: (r) => (r.value === null ? '' : formatMoney(r.value)) },
  { id: 'status', header: t('inward.col.status'), cell: (r) => t(`inward.status.${r.status}`) },
];

export default function ReceiptsPage() {
  const [show, setShow] = useState<Show>('all');
  const orderId = useSearchParams().get('orderId') ?? undefined;
  const list = useApiList(listGoodsReceipts, { filter: { ...(orderId === undefined ? {} : { orderId }), ...(show === 'all' ? {} : { status: show }) } });
  return (
    <DocList title={t('inward.title')} intro={t('inward.intro')} label={t('inward.col.status')}
      show={show} onShow={setShow} all={t('sales.all')} statuses={RECEIPT_STATUSES} name={(s) => t(`inward.status.${s}`)}
      add={{ may: 'inward:write', href: '/purchases/receipts/new', label: t('inward.new') }}
      list={list} columns={columns} empty={t('inward.empty')} />
  );
}
