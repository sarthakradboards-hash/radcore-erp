'use client';
// The opening balances (RAD-170 on RAD-162's #553; ADR-009 §14), under reports:read: each document an opening step
// made, newest first, with the cut-over date they're dated by. Each is read, and approved or rejected, on its own page.
import { formatDate, formatMoney, formatMoment } from '@radcore/lib-common';
import { listOpeningBalances } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useRef, useState } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { Value } from '../../../stock/shared.tsx';
import { CloseOpening } from './close-opening.tsx';
import { openingKind, openingStatus } from './opening-values.ts';

type Doc = z.output<typeof listOpeningBalances.output>['items'][number];

export default function OpeningBalancesPage() {
  const { permissions } = useMe();
  const mayRead = permissions.includes('reports:read');
  const list = useApiList(listOpeningBalances, { filter: {} }, { enabled: mayRead });
  const first = list.pages[0] as z.output<typeof listOpeningBalances.output> | undefined;
  const cutOver = first?.cutOverDate;
  const closedOn = first?.closedOn ?? null;
  const heading = useRef<HTMLHeadingElement>(null);
  const [toHeading] = useState(() => () => { setTimeout(() => heading.current?.focus(), 0); });
  // Numbered, since a rejected one and its re-import can share a kind, a date and a minute.
  const n = (d: Doc) => String(list.items.findIndex((x) => x.id === d.id) + 1);
  const columns: Column<Doc>[] = [
    { id: 'n', header: t('books.opening.col.n'), numeric: true, cell: n },
    { id: 'kind', header: t('books.opening.col.kind'), cell: (d) => (
      <Link href={`/accounts/vyapar/opening/${d.id}`} aria-label={t('books.opening.open', { n: n(d), kind: openingKind(d.kind) })}>{openingKind(d.kind)}</Link>
    ) },
    { id: 'number', header: t('books.opening.col.number'), cell: (d) => d.number ?? '' },
    { id: 'status', header: t('books.opening.col.status'), cell: (d) => openingStatus(d.status) },
    { id: 'date', header: t('books.opening.col.date'), cell: (d) => formatDate(d.businessDate) },
    { id: 'lines', header: t('books.opening.col.lines'), numeric: true, cell: (d) => String(d.lines) },
    { id: 'value', header: t('books.opening.col.value'), numeric: true, cell: (d) => <Value x={d.totals.value} /> },
    { id: 'debit', header: t('books.opening.debits'), numeric: true, cell: (d) => (d.totals.debit === null ? '' : formatMoney(d.totals.debit)) },
    { id: 'credit', header: t('books.opening.credits'), numeric: true, cell: (d) => (d.totals.credit === null ? '' : formatMoney(d.totals.credit)) },
    { id: 'when', header: t('books.opening.col.committed'), cell: (d) => t('books.opening.by', {
      who: d.committedBy.displayName ?? t('books.unknown'), when: formatMoment(d.committedAt) }) },
  ];
  return (
    <>
      <h1 ref={heading} tabIndex={-1}>{t('books.opening.title')}</h1>
      <p>{t('books.opening.intro')}</p>
      {!mayRead ? (
        <>
          <p>{t('books.opening.none')}</p>
          {permissions.includes('migration:approve') ? <p>{t('books.vyapar.close.needsReports')}</p> : null}
        </>
      ) : (
        <>
          {cutOver === undefined ? null : <p>{cutOver === null ? t('books.opening.cutOver.unset') : t('books.opening.cutOver', { date: formatDate(cutOver) })}</p>}
          {closedOn === null ? null : <p>{t('books.vyapar.closed', { date: formatDate(closedOn) })}</p>}
          {first !== undefined && permissions.includes('migration:approve')
            ? <CloseOpening closed={closedOn !== null} waiting={list.items.find((d) => d.status === 'draft')?.id} onRefused={list.refetch} onGone={toHeading} /> : null}
          <DataTable caption={t('books.opening.title')} columns={columns} rowKey={(d) => d.id} list={list} empty={t('books.opening.empty')} />
        </>
      )}
    </>
  );
}
