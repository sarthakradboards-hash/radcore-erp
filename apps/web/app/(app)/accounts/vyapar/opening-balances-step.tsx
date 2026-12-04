'use client';
// Step 4 of the move from Vyapar (RAD-170 on RAD-162's #558; ADR-009 §14): the account balances. Like the opening stock
// its import posts nothing: it makes an opening-balances document, of kind balances, for someone else to approve.
import { formatDate } from '@radcore/lib-common';
import { vyaparOpeningBalancesContract } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { t } from '../../../../lib/i18n/index.ts';
import { ImportStep } from './import-step.tsx';

/** The sheet's headings, as lib-stock's row schema names them. */
const BALANCE_COLUMNS = ['Account', 'Debit', 'Credit'];

/** `mayRead` (reports:read): the documents are read under it. `cutOver`: its date, null while unset, undefined if unread. */
export function OpeningBalancesStep({ mayRead, cutOver }: { mayRead: boolean; cutOver: string | null | undefined }) {
  return (
    <ImportStep step={vyaparOpeningBalancesContract} title={t('books.vyapar.balances.title')} fileLabel={t('books.vyapar.balances.file')}
      checkLabel={t('books.vyapar.balances.check')}
      words={{ ask: (name) => t('books.vyapar.balances.ask', { name }), committed: t('books.vyapar.balances.committed') }}
      done={(
        <>
          <p>{t('books.vyapar.balances.done')}</p>
          {mayRead ? <p><Link href="/accounts/vyapar/opening">{t('books.vyapar.stock.see')}</Link></p> : null}
        </>
      )}>
      <p>{t('books.vyapar.balances.intro')}</p>
      {cutOver === undefined ? null
        : <p>{cutOver === null ? t('books.vyapar.stock.cutOver.unset') : t('books.vyapar.stock.cutOver.balances', { date: formatDate(cutOver) })}</p>}
      <p>{t('books.vyapar.columns', { columns: BALANCE_COLUMNS.join(', ') })}</p>
      <p>{t('books.vyapar.balances.cells')}</p>
      <p>{t('books.vyapar.balances.accounts')}</p>
    </ImportStep>
  );
}
