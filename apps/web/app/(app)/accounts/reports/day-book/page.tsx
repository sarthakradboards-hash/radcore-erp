'use client';
// The day book (RAD-169 on RAD-160's dayBook; ADR-009 §13), under reports:read: every entry over the dates with its
// lines, a page of entries at a time. Starts on today. The range's totals are the server's.
import { dateString, formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { dayBookExport, dayBookContract } from '@radcore/lib-accounts/contract';
import { z } from 'zod';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { cardsOnly } from '../../../../../components/ui/table/table.tsx';
import { useApiList } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { kindText } from '../../shared.tsx';
import { EntryLink } from '../ledger-view.tsx';
import { ExportButton } from '../export-button.tsx';
import { DatesForm, ReportPage, side, useAskedDates } from '../report-frame.tsx';
import { dayRows, type DayRow } from './day-book-rows.ts';

const asked = z.object({ from: dateString(), to: dateString() })
  .refine((r) => r.from <= r.to, { error: t('reports.err.range'), path: ['to'] });

function DayBook() {
  const today = indiaDate(new Date());
  const dates = useAskedDates(asked, { from: today, to: today });
  const list = useApiList(dayBookContract, { filter: dates });
  const totals = (list.pages[0] as z.output<typeof dayBookContract.output> | undefined)?.totals;
  const columns: Column<DayRow>[] = [
    { id: 'date', header: t('reports.date'), cell: (r) => (r.first ? formatDate(r.entry.businessDate) : '') },
    { id: 'entry', header: t('reports.entry'), cell: (r) => {
      const link = <EntryLink id={r.entry.entryId} number={r.entry.entryNumber} />;
      return r.first ? link : cardsOnly(link);
    } },
    { id: 'kind', header: t('reports.kind'), cell: (r) => (r.first ? kindText(r.entry.kind) : '') },
    { id: 'account', header: t('reports.account'), cell: (r) => r.line.accountName },
    { id: 'debit', header: t('reports.debit'), numeric: true, cell: (r) => side(r.line.debit) },
    { id: 'credit', header: t('reports.credit'), numeric: true, cell: (r) => side(r.line.credit) },
  ];
  return (
    <>
      <DatesForm schema={asked} values={dates} fields={[{ name: 'from', label: t('reports.from') }, { name: 'to', label: t('reports.to') }]} />
      {totals === undefined ? null : <ExportButton contract={dayBookExport} filter={dates} />}
      {totals === undefined ? null : (
        <dl className="admin-facts" aria-label={t('reports.ledger.range')}>
          <dt>{t('reports.ledger.debits')}</dt><dd>{formatMoney(totals.debit)}</dd>
          <dt>{t('reports.ledger.credits')}</dt><dd>{formatMoney(totals.credit)}</dd>
        </dl>
      )}
      <DataTable caption={t('reports.day.caption')} columns={columns} rowKey={(r) => r.key}
        list={{ ...list, items: dayRows(list.items) }} count={list.items.length} empty={t('reports.none')} />
    </>
  );
}

export default function DayBookPage() {
  return <ReportPage title={t('reports.day.title')} intro={t('reports.day.intro')}><DayBook /></ReportPage>;
}
