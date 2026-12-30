'use client';
// Credit notes (RAD-125 on RAD-114's contract): what was credited against posted invoices, newest first, a page at a time and
// filtered by status. credit_notes:write writes a new one; someone else approves it, which posts it.
import { getOpeningDocument } from '@radcore/lib-accounts/contract';
import { formatDate, formatMoney } from '@radcore/lib-common';
import { listCreditNotes } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { useApiList, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { type ListFilterValue } from '../../../../components/ui/table/list-filter.tsx';
import { DocList } from '../../doc-list.tsx';
import { numberText } from '../shared.tsx';
import { CREDIT_STATUSES, type CreditRow } from './shared.tsx';

type Show = (typeof CREDIT_STATUSES)[number] | 'all';

const columns: Column<CreditRow>[] = [
  { id: 'number', header: t('sales.number'), cell: (c) => <Link href={`/sales/credit-notes/${c.id}`}>{numberText(c.number)}</Link> },
  { id: 'party', header: t('sales.party'), cell: (c) => c.partyName },
  { id: 'date', header: t('sales.date'), cell: (c) => formatDate(c.businessDate) },
  { id: 'kind', header: t('sales.credit.col.kind'), cell: (c) => t(`sales.credit.kind.${c.kind}`) },
  { id: 'total', header: t('sales.credit.col.total'), numeric: true, total: (c) => c.total, cell: (c) => formatMoney(c.total) },
  { id: 'status', header: t('sales.status'), cell: (c) => t(`sales.credit.status.${c.status}`) },
];

export default function CreditNotesPage() {
  const [show, setShow] = useState<Show>('all');
  const [filter, setFilter] = useState<ListFilterValue>({});
  // From an opening invoice's page (RAD-166): its credit notes only.
  const openingId = useSearchParams().get('openingInvoiceId') ?? '';
  const mayRead = useMe().permissions.includes('reports:read');
  const opening = useApiQuery(getOpeningDocument, { type: 'invoice', id: openingId }, { enabled: openingId !== '' && mayRead }).data;
  const list = useApiList(listCreditNotes, { filter: { ...(show === 'all' ? {} : { status: show }), ...(openingId === '' ? {} : { openingInvoiceId: openingId }), ...filter } });
  return (
    <DocList title={t('sales.credits.title')} intro={t('sales.credits.intro')} label={t('sales.status')}
      show={show} onShow={setShow} all={t('sales.all')} statuses={CREDIT_STATUSES} name={(s) => t(`sales.credit.status.${s}`)}
      add={{ may: 'credit_notes:write', href: '/sales/credit-notes/new', label: t('sales.credits.new') }}
      onFilter={setFilter} list={list} columns={columns} empty={t('sales.credits.empty')}>
      {openingId === '' ? null : (
        <p>
          {t('sales.credit.opening.list', { invoice: opening === undefined ? t('sales.credit.opening.invoice.unread') : t('sales.credit.opening.invoice', { number: opening.number }) })}
          {' '}{opening === undefined ? null : <><Link href={`/accounts/vyapar/documents/invoice/${openingId}`}>{t('sales.credit.opening.open')}</Link>{' '}</>}
          <Link href="/sales/credit-notes">{t('sales.credit.opening.all')}</Link>
        </p>
      )}
    </DocList>
  );
}
