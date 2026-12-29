'use client';
// Orders (RAD-125 on RAD-112's contracts): what customers have ordered, newest first, a page at a time and filtered by
// status, delivery and billing (RAD-256), with a badge for each and for the stock. What's chosen is kept in the address, so Back, a
// reload and a copied link keep it (the search text and dates stay out: ADR-001). sales:write starts a new one; its page confirms it, closes it, or cancels it.
import { formatDate, formatMoney, SALES_ORDER_STATUSES } from '@radcore/lib-common';
import { listOrders } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { useShowFromUrl } from '../../show-from-url.ts';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { type ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { DocList } from '../../doc-list.tsx';
import { numberText, type OrderRow } from '../shared.tsx';
import { useStatusCounts } from '../status-counts.tsx';
import { PROGRESS, ProgressBadge, StockBadge, type Progress } from '../order-badges.tsx';

type Show = (typeof SALES_ORDER_STATUSES)[number] | 'all';

const columns: Column<OrderRow>[] = [
  { id: 'number', header: t('sales.number'), cell: (o) => <Link href={`/sales/orders/${o.id}`}>{numberText(o.number)}</Link> },
  { id: 'party', header: t('sales.party'), cell: (o) => o.partyName },
  { id: 'date', header: t('sales.date'), cell: (o) => formatDate(o.businessDate) },
  { id: 'total', header: t('sales.col.total'), numeric: true, total: (o) => o.total, cell: (o) => (o.total === null ? '' : formatMoney(o.total)) },
  { id: 'status', header: t('sales.status'), cell: (o) => t(`sales.order.status.${o.status}`) },
  { id: 'delivered', header: t('sales.order.delivery.filter'), cell: (o) => <ProgressBadge of="delivered" value={o.delivered} /> },
  { id: 'invoiced', header: t('sales.order.billing.filter'), cell: (o) => <ProgressBadge of="invoiced" value={o.invoiced} /> },
  { id: 'stock', header: t('sales.order.stock'), cell: (o) => <StockBadge value={o.stock} /> },
];

function ProgressFilter({ of, label, value, onChange }: {
  of: 'delivered' | 'invoiced'; label: string; value: Progress | 'all'; onChange: (value: Progress | 'all') => void;
}) {
  const id = useId();
  return (
    <div className="kit-field"><label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.currentTarget.value as Progress | 'all')}>
        <option value="all">{t('sales.all')}</option>
        {PROGRESS.map((p) => <option key={p} value={p}>{t(`sales.order.${of}.${p}`)}</option>)}
      </select>
    </div>
  );
}

export default function OrdersPage() {
  const [show, setShow] = useState<Show>(useShowFromUrl(SALES_ORDER_STATUSES));
  const [delivered, setDelivered] = useState<Progress | 'all'>(useShowFromUrl(PROGRESS, 'delivered'));
  const [invoiced, setInvoiced] = useState<Progress | 'all'>(useShowFromUrl(PROGRESS, 'invoiced'));
  const counts = useStatusCounts('order');
  const [filter, setFilter] = useState<ListFilterValue>({});
  useEffect(() => {
    const q = new URLSearchParams(Object.entries({ status: show, delivered, invoiced }).filter(([, v]) => v !== 'all')).toString();
    window.history.replaceState(null, '', q === '' ? window.location.pathname : `?${q}`);
  }, [show, delivered, invoiced]);
  const progress = { ...(delivered === 'all' ? {} : { delivered }), ...(invoiced === 'all' ? {} : { invoiced }) };
  const list = useApiList(listOrders, { filter: { ...(show === 'all' ? {} : { status: show }), ...progress, ...filter } });
  return (
    <DocList title={t('sales.orders.title')} intro={t('sales.orders.intro')} label={t('sales.status')}
      show={show} onShow={setShow} all={t('sales.all')} statuses={SALES_ORDER_STATUSES} name={(s) => t(`sales.order.status.${s}`)}
      add={{ may: 'sales:write', href: '/sales/orders/new', label: t('sales.orders.new') }}
      tools={<>
        <ProgressFilter of="delivered" label={t('sales.order.delivery.filter')} value={delivered} onChange={setDelivered} />
        <ProgressFilter of="invoiced" label={t('sales.order.billing.filter')} value={invoiced} onChange={setInvoiced} />
      </>}
      counts={counts} onFilter={setFilter} list={list} columns={columns} narrowed={Object.keys(progress).length > 0}
      empty={Object.keys(progress).length > 0 ? t('sales.orders.empty.filtered') : t('sales.orders.empty')}>
      <p>{t('sales.order.stock.hint')}</p>
    </DocList>
  );
}
