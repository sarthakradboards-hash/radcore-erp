'use client';
// Orders (RAD-125 on RAD-112's contracts): what customers have ordered, newest first, a page at a time and filtered by
// status, delivery and billing (RAD-256), with a badge for each and for the stock. What's chosen lives in the address and nowhere else,
// so Back, a reload, a copied link and the menu all agree with the list (the search text and dates stay out: ADR-001). sales:write starts a new one; its page confirms it, closes it, or cancels it.
import { formatDate, formatMoney, SALES_ORDER_STATUSES } from '@radcore/lib-common';
import { listOrders } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useId, useState } from 'react';
import { useShowFromUrl } from '../../show-from-url.ts';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { type ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { DocList } from '../../doc-list.tsx';
import { numberText, type OrderRow } from '../shared.tsx';
import { useStatusCounts } from '../status-counts.tsx';
import { PROGRESS, ProgressBadge, StockBadge, type Progress } from '../order-badges.tsx';

/** Writes one choice to the address, which the page reads it back from. "No filter" is '': `all` means delivered or billed in full. */
function choose(param: string, value: string): void {
  const q = new URLSearchParams(window.location.search);
  if (value === '') q.delete(param);
  else q.set(param, value);
  window.history.replaceState(null, '', q.size === 0 ? window.location.pathname : `?${q.toString()}`);
}

const columns: Column<OrderRow>[] = [
  { id: 'number', header: t('sales.number'), cell: (o) => <Link href={`/sales/orders/${o.id}`}>{numberText(o.number)}</Link> },
  { id: 'party', header: t('sales.party'), cell: (o) => o.partyName },
  { id: 'date', header: t('sales.date'), cell: (o) => formatDate(o.businessDate) },
  { id: 'total', header: t('sales.col.total'), numeric: true, total: (o) => o.total, cell: (o) => (o.total === null ? '' : formatMoney(o.total)) },
  { id: 'status', header: t('sales.status'), cell: (o) => t(`sales.order.status.${o.status}`),
    beside: (o) => (o.waitingApproval ? <> <span className="kit-badge" data-tone="warn">{t('sales.order.waitingApproval')}</span></> : null) },
  { id: 'delivered', header: t('sales.order.delivery.filter'), cell: (o) => <ProgressBadge of="delivered" value={o.delivered} /> },
  { id: 'invoiced', header: t('sales.order.billing.filter'), cell: (o) => <ProgressBadge of="invoiced" value={o.invoiced} /> },
  { id: 'stock', header: t('sales.order.stock'), cell: (o) => <StockBadge value={o.stock} /> },
];

function ProgressFilter({ of, label, value, onChange }: {
  of: 'delivered' | 'invoiced'; label: string; value: Progress | ''; onChange: (value: Progress | '') => void;
}) {
  const id = useId();
  return (
    <div className="kit-field"><label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.currentTarget.value as Progress | '')}>
        <option value="">{t('sales.all')}</option>
        {PROGRESS.map((p) => <option key={p} value={p}>{t(`sales.order.${of}.${p}`)}</option>)}
      </select>
    </div>
  );
}

export default function OrdersPage() {
  const show = useShowFromUrl(SALES_ORDER_STATUSES);
  const asked = useSearchParams();
  const delivered = PROGRESS.find((p) => p === asked.get('delivered')) ?? '';
  const invoiced = PROGRESS.find((p) => p === asked.get('invoiced')) ?? '';
  const counts = useStatusCounts('order');
  const [filter, setFilter] = useState<ListFilterValue>({});
  const progress = { ...(delivered === '' ? {} : { delivered }), ...(invoiced === '' ? {} : { invoiced }) };
  const list = useApiList(listOrders, { filter: { ...(show === 'all' ? {} : { status: show }), ...progress, ...filter } });
  return (
    <DocList title={t('sales.orders.title')} intro={t('sales.orders.intro')} label={t('sales.status')}
      show={show} onShow={(s) => choose('status', s === 'all' ? '' : s)} all={t('sales.all')} statuses={SALES_ORDER_STATUSES} name={(s) => t(`sales.order.status.${s}`)}
      add={{ may: 'sales:write', href: '/sales/orders/new', label: t('sales.orders.new') }}
      tools={<>
        <ProgressFilter of="delivered" label={t('sales.order.delivery.filter')} value={delivered} onChange={(v) => choose('delivered', v)} />
        <ProgressFilter of="invoiced" label={t('sales.order.billing.filter')} value={invoiced} onChange={(v) => choose('invoiced', v)} />
      </>}
      counts={counts} onFilter={setFilter} list={list} columns={columns} narrowed={Object.keys(progress).length > 0}
      onUnnarrow={() => { choose('delivered', ''); choose('invoiced', ''); }}
      empty={t('sales.orders.empty')}>
      <p className="kit-field-hint">{t('sales.order.stock.hint')}</p>
    </DocList>
  );
}
