'use client';
// TDS deducted and deposited (RAD-168 on RAD-158's routes, ADR-009 §4): every deduction, newest first, or only those a
// deposit can still pay (tds:read), each with its payee, section, document and amount; under payments:write (and the bank
// accounts' money_accounts:read) a challan's deposit is recorded. Every figure on the list is the server's.
import { formatDate, formatMoney } from '@radcore/lib-common';
import { listTdsDeductions, listTdsSections } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import { useState } from 'react';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ChoiceButtons } from '../../admin/shared.tsx';
import { asWritten } from '../../admin/decimal.ts';
import { DepositForm } from './deposit-form.tsx';
import { sourceOf, stateOf, type Deduction } from './deposit-values.ts';

type Show = 'open' | 'all';

export default function TdsPage() {
  const { permissions } = useMe();
  const mayRead = permissions.includes('tds:read');
  const mayDeposit = permissions.includes('payments:write') && permissions.includes('money_accounts:read');
  const sections = useApiQuery(listTdsSections, {}, { enabled: mayRead });
  const [show, setShow] = useState<Show>('open');
  const list = useApiList(listTdsDeductions, { filter: show === 'open' ? { open: true } : {} }, { enabled: mayRead });
  const sectionName = (id: string) => sections.data?.items.find((s) => s.id === id)?.code ?? t('books.tdsDeposit.noSection');
  const rowNumber = (d: Deduction) => String(list.items.findIndex((x) => x.id === d.id) + 1);
  const columns: Column<Deduction>[] = [
    { id: 'n', header: t('books.tdsDeposit.col.n'), numeric: true, cell: rowNumber },
    { id: 'date', header: t('books.tdsDeposit.col.date'), cell: (d) => formatDate(d.businessDate) },
    { id: 'party', header: t('books.tdsDeposit.col.party'), cell: (d) => d.partyName },
    { id: 'section', header: t('books.tdsDeposit.col.section'), cell: (d) => sectionName(d.sectionId) },
    { id: 'source', header: t('books.tdsDeposit.col.source'), cell: (d) => {
      const source = sourceOf(d.sourceTable);
      if (source === null) return t('books.tdsDeposit.source.other');
      // A link only where the person may open it; the name carries the row, so each link's is its own.
      return !permissions.includes(source.perm) ? t(source.label) : (
        <Link href={`${source.path}/${d.sourceId}`} aria-label={t('books.tdsDeposit.source.open', { what: t(source.label), party: d.partyName,
          date: formatDate(d.businessDate), n: rowNumber(d) })}>{t(source.label)}</Link>
      );
    } },
    { id: 'base', header: t('books.tdsDeposit.col.base'), numeric: true, total: (d) => d.base, cell: (d) => formatMoney(d.base) },
    { id: 'rate', header: t('books.tdsDeposit.col.rate'), numeric: true, cell: (d) => asWritten(d.rate) },
    { id: 'amount', header: t('books.tdsDeposit.col.amount'), numeric: true, total: (d) => d.amount, cell: (d) => formatMoney(d.amount) },
    { id: 'state', header: t('books.tdsDeposit.col.state'), cell: (d) => t(`books.tdsDeposit.state.${stateOf(d)}`) },
  ];
  return (
    <>
      <h1>{t('books.tdsDeposit.title')}</h1>
      <p>{t('books.tdsDeposit.intro')}</p>
      {!mayRead ? <p>{t('books.tdsDeposit.none')}</p> : (
        <>
          {mayDeposit ? <DepositForm sectionName={sectionName} /> : null}
          <h2>{t('books.tdsDeposit.deducted')}</h2>
          <div className="admin-toolbar">
            <ChoiceButtons<Show> label={t('books.tdsDeposit.show')} value={show} onChange={setShow}
              options={[{ value: 'open', label: t('books.tdsDeposit.show.open') }, { value: 'all', label: t('books.tdsDeposit.show.all') }]} />
          </div>
          <DataTable caption={t('books.tdsDeposit.deducted')} columns={columns} rowKey={(d) => d.id} list={list}
            empty={t(show === 'open' ? 'books.tdsDeposit.nothingOpen' : 'books.tdsDeposit.empty')} />
        </>
      )}
    </>
  );
}
