'use client';
// Step 5 of the move from Vyapar (RAD-170 on RAD-166's #765; ADR-009 §14): the open documents. Unlike the stock and the
// balances its import posts at once, with no approval, and only once.
import { listOpeningDocuments, vyaparOpenDocumentsContract } from '@radcore/lib-accounts/contract';
import { formatDate } from '@radcore/lib-common';
import Link from 'next/link';
import { useState } from 'react';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ImportStep } from './import-step.tsx';
import { importedOnArrival } from './import-values.ts';

/** The sheet's headings, as lib-accounts' row schema names them. */
const COLUMNS = ['Type', 'Party', 'Number', 'Date', 'Due Date', 'Place of Supply', 'GST Rate', 'Taxable', 'Tax', 'Unpaid'];

/** `mayRead` (reports:read): the documents are read under it. `cutOver`: its date, null while unset, undefined if unread. */
export function OpeningDocumentsStep({ mayRead, cutOver }: { mayRead: boolean; cutOver: string | null | undefined }) {
  // Imported once only. A sheet of two zero totals leaves no document to see here, so the server refuses that case.
  const imported = useApiQuery(listOpeningDocuments, { filter: {}, limit: 1 }, { enabled: mayRead });
  const see = <p><Link href="/accounts/vyapar/documents">{t('books.vyapar.documents.see')}</Link></p>;
  const [already, setAlready] = useState<boolean>();
  const first = importedOnArrival(already, imported.isFetchedAfterMount, imported.data?.items.length ?? 0);
  if (first !== already) setAlready(first);
  if (mayRead && first === undefined) return <p>{t('loading')}</p>;
  if (first === true) {
    return (
      <section aria-labelledby="step-documents">
        <h2 id="step-documents">{t('books.vyapar.documents.title')}</h2>
        <p>{t('books.vyapar.documents.already')}</p>
        {see}
      </section>
    );
  }
  return (
    <ImportStep step={vyaparOpenDocumentsContract} title={t('books.vyapar.documents.title')} fileLabel={t('books.vyapar.documents.file')}
      checkLabel={t('books.vyapar.documents.check')}
      words={{ ask: (name) => t('books.vyapar.documents.ask', { name }), committed: t('books.vyapar.documents.committed') }}
      refusals={{ import_committed: t('books.vyapar.documents.already') }} done={mayRead ? see : null}>
      <p>{t('books.vyapar.documents.intro')}</p>
      {cutOver === undefined ? null
        : <p>{cutOver === null ? t('books.vyapar.stock.cutOver.unset') : t('books.vyapar.documents.cutOver', { date: formatDate(cutOver) })}</p>}
      <p>{t('books.vyapar.columns', { columns: COLUMNS.join(', ') })}</p>
      <p>{t('books.vyapar.documents.cells')}</p>
      <p>{t('books.vyapar.documents.totals')}</p>
      <p>{t('books.vyapar.documents.none')}</p>
    </ImportStep>
  );
}
