'use client';
// Vyapar's open documents as they came in (RAD-170 on RAD-166's #765; ADR-009 §14), under reports:read: newest first
// by Vyapar's date, with what has been paid or used since.
import { listOpeningDocuments } from '@radcore/lib-accounts/contract';
import { formatDate } from '@radcore/lib-common';
import Link from 'next/link';
import { useState } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ChoiceButtons } from '../../../admin/shared.tsx';
import { amountText, TYPES, typeText, type OpeningDocument } from './document-values.ts';

const columns: Column<OpeningDocument>[] = [
  { id: 'number', header: t('books.documents.col.number'), cell: (d) => (
    <Link href={`/accounts/vyapar/documents/${d.type}/${d.id}`}
      aria-label={t('books.documents.open', { type: typeText(d.type), number: d.number, party: d.partyName })}>{d.number}</Link>
  ) },
  { id: 'type', header: t('books.documents.col.type'), cell: (d) => typeText(d.type) },
  { id: 'party', header: t('books.documents.col.party'), cell: (d) => d.partyName },
  { id: 'date', header: t('books.documents.col.date'), cell: (d) => formatDate(d.date) },
  { id: 'due', header: t('books.documents.col.due'), cell: (d) => (d.dueDate === null ? '' : formatDate(d.dueDate)) },
  { id: 'amount', header: t('books.documents.col.amount'), numeric: true, cell: (d) => amountText(d.amount) },
  { id: 'settled', header: t('books.documents.col.settled'), numeric: true, cell: (d) => amountText(d.settled) },
  { id: 'open', header: t('books.documents.col.open'), numeric: true, cell: (d) => amountText(d.open) },
];

export default function OpeningDocumentsPage() {
  const mayRead = useMe().permissions.includes('reports:read');
  const [type, setType] = useState<OpeningDocument['type'] | 'all'>('all');
  const list = useApiList(listOpeningDocuments, { filter: type === 'all' ? {} : { type } }, { enabled: mayRead });
  return (
    <>
      <h1>{t('books.documents.title')}</h1>
      <p>{t('books.documents.intro')}</p>
      {!mayRead ? <p>{t('books.documents.noRead')}</p> : (
        <>
          <ChoiceButtons label={t('books.documents.show')} value={type} onChange={setType}
            options={[{ value: 'all', label: t('books.documents.all') }, ...TYPES.map((v) => ({ value: v, label: typeText(v) }))]} />
          <DataTable caption={t('books.documents.title')} columns={columns} rowKey={(d) => `${d.type}:${d.id}`} list={list}
            empty={t('books.documents.empty')} />
        </>
      )}
    </>
  );
}
