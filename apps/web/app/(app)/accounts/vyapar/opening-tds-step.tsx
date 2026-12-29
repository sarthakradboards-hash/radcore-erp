'use client';
// Step 6 of the move from Vyapar (RAD-170 on RAD-166's #786; ADR-009 §4, §14): the TDS deducted so far this year. It
// posts at once and only once, and a file with no rows records that there is none. It has no list of its own.
import { vyaparTdsContract } from '@radcore/lib-accounts/contract';
import { addDays, financialYear, formatDate } from '@radcore/lib-common';
import { t } from '../../../../lib/i18n/index.ts';
import { ImportStep } from './import-step.tsx';

/** The sheet's headings, as lib-accounts' row schema names them. */
const COLUMNS = ['Party', 'Section', 'Date', 'Base', 'Rate', 'Amount', 'Deposited'];

/** `cutOver`: its date, null while unset, undefined if unread. */
export function OpeningTdsStep({ cutOver }: { cutOver: string | null | undefined }) {
  const day = typeof cutOver === 'string' ? addDays(cutOver, -1) : null;
  return (
    <ImportStep step={vyaparTdsContract} title={t('books.vyapar.tds.title')} fileLabel={t('books.vyapar.tds.file')}
      checkLabel={t('books.vyapar.tds.check')}
      words={{ ask: (name) => t('books.vyapar.tds.ask', { name }), committed: t('books.vyapar.tds.committed') }}
      none={{ checked: t('books.vyapar.tds.none.checked'), action: t('books.vyapar.tds.none.action'), ask: (name) => t('books.vyapar.tds.none.ask', { name }),
        title: t('books.vyapar.tds.none.title'), committed: t('books.vyapar.tds.none.committed') }}
      refusals={{ import_committed: t('books.vyapar.tds.already') }} done={null}>
      <p>{t('books.vyapar.tds.intro')}</p>
      {cutOver === undefined ? null
        : <p>{day === null ? t('books.vyapar.stock.cutOver.unset') : t('books.vyapar.tds.dates', { from: formatDate(financialYear(day).start), to: formatDate(day) })}</p>}
      <p>{t('books.vyapar.columns', { columns: COLUMNS.join(', ') })}</p>
      <p>{t('books.vyapar.tds.cells')}</p>
      <p>{t('books.vyapar.tds.deposited')}</p>
      <p>{t('books.vyapar.tds.empty')}</p>
    </ImportStep>
  );
}
