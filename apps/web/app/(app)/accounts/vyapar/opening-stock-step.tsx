'use client';
// Step 3 of the move from Vyapar (RAD-170 on RAD-162's #553; ADR-009 §14): the opening stock. Its import posts
// nothing: it makes an opening-balances document that waits for someone else's approval.
import { formatDate } from '@radcore/lib-common';
import { listOpeningBalances, vyaparOpeningStockContract } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ImportStep } from './import-step.tsx';

/** The sheet's headings, as lib-stock's row schema names them. */
const STOCK_COLUMNS = ['SKU', 'Place', 'Quantity', 'Value', 'Serials', 'Chassis'];

/** `mayRead` (reports:read): the cut-over date and the documents are read under it. */
export function OpeningStockStep({ mayRead }: { mayRead: boolean }) {
  // The cut-over date comes with the documents' list; the screens can't read settings. Without it, the check says.
  const cutOver = useApiQuery(listOpeningBalances, { filter: { kind: 'stock' }, limit: 1 }, { enabled: mayRead }).data?.cutOverDate;
  return (
    <ImportStep step={vyaparOpeningStockContract} title={t('books.vyapar.stock.title')} fileLabel={t('books.vyapar.stock.file')}
      checkLabel={t('books.vyapar.stock.check')}
      words={{ ask: (name) => t('books.vyapar.stock.ask', { name }), committed: t('books.vyapar.stock.committed') }}
      done={(
        <>
          <p>{t('books.vyapar.stock.done')}</p>
          {mayRead ? <p><Link href="/accounts/vyapar/opening">{t('books.vyapar.stock.see')}</Link></p> : null}
        </>
      )}>
      <p>{t('books.vyapar.stock.intro')}</p>
      {cutOver === undefined ? null
        : <p>{cutOver === null ? t('books.vyapar.stock.cutOver.unset') : t('books.vyapar.stock.cutOver', { date: formatDate(cutOver) })}</p>}
      <p>{t('books.vyapar.columns', { columns: STOCK_COLUMNS.join(', ') })}</p>
      <p>{t('books.vyapar.stock.cells')}</p>
    </ImportStep>
  );
}
