'use client';
// Quotes (RAD-125 on RAD-112's contracts): what was offered to each customer, newest first, a page at a time and
// filtered by status. sales:write starts a new one; its page sends it, records the answer, or turns it into an order.
import { SALES_QUOTE_STATUSES } from '@radcore/lib-common';
import { listQuotes } from '@radcore/lib-sales/contract';
import { formatDate, formatMoney } from '@radcore/lib-common';
import Link from 'next/link';
import { useState } from 'react';
import { chooseInUrl, useShowFromUrl } from '../../show-from-url.ts';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { type ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { DocList } from '../../doc-list.tsx';
import { numberText, type QuoteRow } from '../shared.tsx';
import { useStatusCounts } from '../status-counts.tsx';
import { isPast } from '../status.ts';
import '../../../../components/ui/table/table.css';

type Show = (typeof SALES_QUOTE_STATUSES)[number] | 'all';

const columns: Column<QuoteRow>[] = [
  { id: 'number', header: t('sales.number'), cell: (q) => <Link href={`/sales/quotes/${q.id}`}>{numberText(q.number)}</Link> },
  { id: 'party', header: t('sales.party'), cell: (q) => q.partyName },
  { id: 'date', header: t('sales.date'), cell: (q) => formatDate(q.businessDate) },
  { id: 'valid', header: t('sales.quote.validUntil'), cell: (q) => (q.validUntil === null ? t('sales.quote.noValidUntil') : formatDate(q.validUntil)) },
  { id: 'total', header: t('sales.col.total'), numeric: true, total: (q) => q.total, cell: (q) => (q.total === null ? '' : formatMoney(q.total)) },
  { id: 'status', header: t('sales.status'), cell: (q) => (
    <>
      {t(q.orderWaiting ? 'sales.quote.status.waiting' : `sales.quote.status.${q.status}`)}
      {q.status === 'sent' && isPast(q.validUntil) ? <> <span className="kit-badge" data-tone="warn">{t('sales.quote.pastDate')}</span></> : null}
    </>
  ) },
];

export default function QuotesPage() {
  const show: Show = useShowFromUrl(SALES_QUOTE_STATUSES);
  const counts = useStatusCounts('quote');
  const [filter, setFilter] = useState<ListFilterValue>({});
  const list = useApiList(listQuotes, { filter: { ...(show === 'all' ? {} : { status: show }), ...filter } });
  return (
    <DocList title={t('sales.quotes.title')} intro={t('sales.quotes.intro')} label={t('sales.status')}
      show={show} onShow={(s) => chooseInUrl({ status: s })} all={t('sales.all')} statuses={SALES_QUOTE_STATUSES} name={(s) => t(`sales.quote.status.${s}`)}
      add={{ may: 'sales:write', href: '/sales/quotes/new', label: t('sales.quotes.new') }}
      counts={counts} onFilter={setFilter} list={list} columns={columns} empty={t('sales.quotes.empty')} />
  );
}
