'use client';
// What the account and party ledgers show alike (RAD-169 on RAD-160's ledgers; ADR-009 §13): the range's opening and
// closing balances and totals, then its lines a page at a time, each with the server's running balance.
import { formatDate, formatMoney } from '@radcore/lib-common';
import type { accountLedgerContract } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { keepWhole } from '../../../../components/ui/table/keep-whole.tsx';
import { t } from '../../../../lib/i18n/index.ts';
import { kindText } from '../shared.tsx';
import { side } from './report-frame.tsx';

type Ledger = z.output<typeof accountLedgerContract.output>;
type Line = Ledger['items'][number];
type List = Parameters<typeof DataTable<Line>>[0]['list'] & { pages: readonly unknown[] };

/** An entry's number, a link where the person may open the journal. */
export function EntryLink({ id, number }: { id: string; number: string }) {
  return useMe().permissions.includes('journal:read') ? <Link href={`/accounts/journal/${id}`}>{keepWhole(number)}</Link> : <>{keepWhole(number)}</>;
}

/** `withAccount`: a party's lines are on more than one account, so each names its own. `withOtherSide`: the cash and bank
 * books name each line's other side, which only their route sends. */
export function LedgerView({ caption, list, withAccount = false, withOtherSide = false, exporting }: {
  caption: string; list: List; withAccount?: boolean; withOtherSide?: boolean; exporting: ReactNode;
}) {
  // Every page carries the same figures for the whole range.
  const range = list.pages[0] as Ledger | undefined;
  const columns: Column<Line>[] = [
    { id: 'date', header: t('reports.date'), cell: (l) => formatDate(l.businessDate) },
    { id: 'entry', header: t('reports.entry'), cell: (l) => <EntryLink id={l.entryId} number={l.entryNumber} /> },
    { id: 'kind', header: t('reports.kind'), cell: (l) => kindText(l.kind) },
    ...(withAccount ? [{ id: 'account', header: t('reports.account'), cell: (l: Line) => l.accountName }] : []),
    ...(withOtherSide ? [{ id: 'otherSide', header: t('reports.cash.otherSide'), cell: (l: Line) => (l as Line & { otherSide: string }).otherSide }] : []),
    { id: 'debit', header: t('reports.debit'), numeric: true, cell: (l) => side(l.debit) },
    { id: 'credit', header: t('reports.credit'), numeric: true, cell: (l) => side(l.credit) },
    { id: 'balance', header: t('reports.balance'), numeric: true, cell: (l) => formatMoney(l.balance) },
  ];
  return (
    <>
      {range === undefined ? null : exporting}
      {range === undefined ? null : (
        <dl className="admin-facts" aria-label={t('reports.ledger.range')}>
          <dt>{t('reports.ledger.opening')}</dt><dd>{formatMoney(range.opening)}</dd>
          <dt>{t('reports.ledger.debits')}</dt><dd>{formatMoney(range.totals.debit)}</dd>
          <dt>{t('reports.ledger.credits')}</dt><dd>{formatMoney(range.totals.credit)}</dd>
          <dt>{t('reports.ledger.closing')}</dt><dd>{formatMoney(range.closing)}</dd>
        </dl>
      )}
      <DataTable cards={false} caption={caption} columns={columns} rowKey={(l) => l.journalLineId} list={list} empty={t('reports.ledger.empty')} />
    </>
  );
}
