'use client';
// Payments (RAD-126 on RAD-116's read routes): receipts, payments and refunds, newest first, a page at a time, filtered by what they
// are and where they stand, searched by number or party's name and by date (RAD-259). payments:read (all-only). The reference is shown in full: it is an approval code, a UTR or a cheque number,
// never card digits. payments:write records a new one.
import { formatDate, formatMoney } from '@radcore/lib-common';
import { listPaymentsContract } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import type { ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ChoiceButtons } from '../../admin/shared.tsx';
import { DocList } from '../../doc-list.tsx';
import { useDatesFromUrl, useKeepInUrl, useShowFromUrl } from '../../show-from-url.ts';

type Row = z.output<typeof listPaymentsContract.output>['items'][number];
const KINDS = ['receipt', 'payment', 'refund'] as const;
const STATUSES = ['draft', 'posted', 'cancelled'] as const;

const columns: Column<Row>[] = [
  { id: 'date', header: t('books.pay.list.col.date'), cell: (p) => formatDate(p.businessDate) },
  { id: 'number', header: t('books.pay.list.col.number'), cell: (p) => <Link href={`/accounts/payments/${p.id}`}>{p.number ?? t(p.awaitingApproval ? 'books.pay.list.waiting' : 'books.pay.list.refused')}</Link> },
  { id: 'kind', header: t('books.pay.list.col.kind'), cell: (p) => t(`books.pay.kind.short.${p.kind}`) },
  { id: 'party', header: t('books.pay.list.col.party'), cell: (p) => p.partyName },
  { id: 'amount', header: t('books.pay.list.col.amount'), numeric: true, total: (p) => p.amount, cell: (p) => formatMoney(p.amount) },
  { id: 'account', header: t('books.pay.list.col.account'), cell: (p) => p.accountName },
  { id: 'reference', header: t('books.pay.list.col.reference'), cell: (p) => p.reference ?? '' },
  { id: 'status', header: t('books.pay.list.col.status'), cell: (p) => t(`books.pay.status.${p.status}`) },
];

export default function PaymentsPage() {
  const [kind, setKind] = useState<(typeof KINDS)[number] | 'all'>(useShowFromUrl(KINDS, 'kind'));
  const [status, setStatus] = useState<(typeof STATUSES)[number] | 'all'>(useShowFromUrl(STATUSES));
  const asked = useDatesFromUrl();
  const [initialDates] = useState(asked);
  const [filter, setFilter] = useState<ListFilterValue>(initialDates === undefined ? {} : { dates: initialDates });
  useKeepInUrl({ status, kind, ...filter.dates });
  const list = useApiList(listPaymentsContract, { filter: { ...(kind === 'all' ? {} : { kind }), ...(status === 'all' ? {} : { status }), ...filter } });
  return (
    <DocList title={t('books.pay.list.title')} intro={t('books.pay.list.intro')} label={t('books.pay.list.col.status')}
      show={status} onShow={setStatus} all={t('books.pay.list.all')} statuses={STATUSES} name={(s) => t(`books.pay.status.${s}`)}
      tools={<ChoiceButtons label={t('books.pay.list.col.kind')} value={kind} onChange={setKind} options={[
        { value: 'all', label: t('books.pay.list.all') }, ...KINDS.map((k) => ({ value: k, label: t(`books.pay.kind.short.${k}`) })),
      ]} />}
      add={{ may: 'payments:write', href: '/accounts/payments/new', label: t('books.pay.list.new') }}
      onFilter={setFilter} initialDates={initialDates} list={list} columns={columns} empty={t('books.pay.list.empty')} />
  );
}
