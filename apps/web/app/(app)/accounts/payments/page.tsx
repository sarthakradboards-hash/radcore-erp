'use client';
// Payments (RAD-126 on RAD-116's read routes): receipts, payments and refunds, newest first, a page at a time, filtered by what they
// are and where they stand, searched by number or party's name and by date (RAD-259). payments:read (all-only). The reference is shown in full: it is an approval code, a UTR or a cheque number,
// never card digits. payments:write records a new one.
import { formatDate, formatMoney } from '@radcore/lib-common';
import { listPaymentsContract } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import type { z } from 'zod';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ChoiceButtons } from '../../admin/shared.tsx';
import { DocList } from '../../doc-list.tsx';
import { chooseInUrl, useListFilter, useShowFromUrl } from '../../show-from-url.ts';

type Row = z.output<typeof listPaymentsContract.output>['items'][number];
const KINDS = ['receipt', 'payment', 'refund'] as const;
const STATUSES = ['draft', 'posted', 'cancelled'] as const;

const columns: Column<Row>[] = [
  { id: 'date', header: t('books.pay.list.col.date'), cell: (p) => formatDate(p.businessDate) },
  { id: 'number', header: t('books.pay.list.col.number'), cell: (p) => <Link className={p.number === null ? 'kit-wraps' : undefined} href={`/accounts/payments/${p.id}`}>{p.number ?? t(p.awaitingApproval ? 'books.pay.list.waiting' : 'books.pay.list.refused')}</Link> },
  { id: 'kind', header: t('books.pay.list.col.kind'), cell: (p) => t(`books.pay.kind.short.${p.kind}`) },
  { id: 'party', header: t('books.pay.list.col.party'), cell: (p) => p.partyName },
  { id: 'amount', header: t('books.pay.list.col.amount'), numeric: true, cell: (p) => formatMoney(p.amount) },
  { id: 'account', header: t('books.pay.list.col.account'), cell: (p) => p.accountName },
  { id: 'reference', header: t('books.pay.list.col.reference'), cell: (p) => p.reference ?? '' },
  { id: 'status', header: t('books.pay.list.col.status'), cell: (p) => t(`books.pay.status.${p.status}`) },
];

export default function PaymentsPage() {
  const kind = useShowFromUrl(KINDS, 'kind');
  const status = useShowFromUrl(STATUSES);
  const { filter, dates, onFilter } = useListFilter();
  // A total only of one kind's posted rows: money in added to money out, or a draft or cancelled one, is no figure (RAD-278 D-040).
  const totalled: Column<Row>[] = kind === 'all' ? columns
    : columns.map((c): Column<Row> => (c.id === 'amount' ? { ...c, total: (p: Row) => (p.status === 'posted' ? p.amount : null) } : c));
  const list = useApiList(listPaymentsContract, { filter: { ...(kind === 'all' ? {} : { kind }), ...(status === 'all' ? {} : { status }), ...filter } });
  return (
    <DocList title={t('books.pay.list.title')} intro={t('books.pay.list.intro')} label={t('books.pay.list.col.status')}
      show={status} onShow={(s) => chooseInUrl({ status: s })} all={t('books.pay.list.all')} statuses={STATUSES} name={(s) => t(`books.pay.status.${s}`)}
      tools={<ChoiceButtons label={t('books.pay.list.col.kind')} value={kind} onChange={(k) => chooseInUrl({ kind: k })} options={[
        { value: 'all', label: t('books.pay.list.all') }, ...KINDS.map((k) => ({ value: k, label: t(`books.pay.kind.short.${k}`) })),
      ]} />}
      add={{ may: 'payments:write', href: '/accounts/payments/new', label: t('books.pay.list.new') }}
      onFilter={onFilter} dates={dates} list={list} columns={totalled} empty={t('books.pay.list.empty')} />
  );
}
