'use client';
// Expenses (RAD-168 on RAD-152's routes, ADR-009 §3): a supplier's bill for a cost, newest first, a page at a time, filtered
// by status, searched by number or payee's name and by date (RAD-259). expenses:read. Each opens on its own page, where expenses:write posts, deletes or cancels it.
import { HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { formatDate, formatMoney } from '@radcore/lib-common';
import { listExpenses } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import type { ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { DocList } from '../../doc-list.tsx';
import { afterDelete, expenseTitle } from './expense-values.ts';

type Row = z.output<typeof listExpenses.output>['items'][number];
type Show = Row['status'] | 'all';
const STATUSES = ['draft', 'posted', 'cancelled'] as const;

const columns: Column<Row>[] = [
  { id: 'date', header: t('books.expense.col.date'), cell: (r) => formatDate(r.businessDate) },
  { id: 'number', header: t('books.expense.col.number'), cell: (r) => <Link href={`/accounts/expenses/${r.id}`}>{expenseTitle(r)}</Link> },
  { id: 'supplier', header: t('books.expense.supplier'), cell: (r) => r.supplierName ?? t('books.expense.noSupplier') },
  { id: 'invoice', header: t('books.expense.supplierBill'), cell: (r) => r.supplierInvoiceNumber },
  { id: 'paid', header: t('books.expense.col.paid'), cell: (r) => t(r.onCredit ? 'books.expense.onCredit' : 'books.expense.atOnce') },
  { id: 'total', header: t('books.expense.col.total'), numeric: true, total: (r) => r.statedTotal, cell: (r) => formatMoney(r.statedTotal) },
  { id: 'status', header: t('books.expense.col.status'),
    cell: (r) => t(r.awaitingApproval ? 'books.expense.status.awaiting' : `books.expense.status.${r.status}`) },
];

export default function ExpensesPage() {
  const mayRead = useMe().permissions.includes('expenses:read');
  const [show, setShow] = useState<Show>('all');
  const [filter, setFilter] = useState<ListFilterValue>({});
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!afterDelete.focusList) return;
    afterDelete.focusList = false;
    heading.current?.focus();
  }, []);
  const list = useApiList(listExpenses, { filter: { ...(show === 'all' ? {} : { status: show }), ...filter } }, { enabled: mayRead });
  if (!mayRead) return <PageState title={t('books.expense.title')} action={<HomeLink />}><p>{t('books.expense.intro')}</p><p>{t('books.expense.none')}</p></PageState>;
  return (
    <DocList heading={heading} title={t('books.expense.title')} intro={t('books.expense.intro')} label={t('books.expense.col.status')}
      show={show} onShow={setShow} all={t('books.expense.all')} statuses={STATUSES} name={(s) => t(`books.expense.status.${s}`)}
      add={{ may: 'expenses:write', href: '/accounts/expenses/new', label: t('books.expense.form.new') }}
      onFilter={setFilter} searchLabel={t('books.expense.search')} list={list} columns={columns} empty={t('books.expense.empty')} />
  );
}
