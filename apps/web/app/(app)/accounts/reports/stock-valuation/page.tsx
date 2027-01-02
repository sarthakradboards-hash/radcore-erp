'use client';
// Stock valuation as at a date (RAD-169 on RAD-160's stockValuation; ADR-009 §13), under reports:read: each item and
// place holding stock, its quantity, average rate and value, and the value of all the search covers. Rates and values are
// cost(), masked without cost:read. Every figure is the server's.
import { dateString, formatDate, indiaDate, isMasked } from '@radcore/lib-common';
import { stockValuationContract, stockValuationExport } from '@radcore/lib-stock/contract';
import { useState } from 'react';
import { z } from 'zod';
import { SearchBox } from '../../../../../components/ui/form/search-box.tsx';
import { Pii } from '../../../../../components/ui/masked.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { asPrice, asQuantity } from '../../../admin/decimal.ts';
import { Value } from '../../../stock/shared.tsx';
import { ExportButton } from '../export-button.tsx';
import { DatesForm, ReportPage, useAskedDates } from '../report-frame.tsx';
import { dated } from '../../../../../components/ui/dated.tsx';

const asked = z.object({ asAt: dateString() });
type Valuation = z.output<typeof stockValuationContract.output>;
type Row = Valuation['items'][number];

// A rate is a price to six places, shown to the paise at least; none at a quantity of 0.
const rate = (x: Row['rate']) => (x === null ? '' : isMasked(x) ? <Pii value={x} /> : asPrice(x));

function StockValuation() {
  const dates = useAskedDates(asked, { asAt: indiaDate(new Date()) });
  const [search, setSearch] = useState('');
  // The export takes the same filter, so the file holds what the search shows.
  const filter = { ...dates, ...(search === '' ? {} : { search }) };
  const list = useApiList(stockValuationContract, { filter });
  // Every page carries the same day and total.
  const whole = list.pages[0] as Valuation | undefined;
  const columns: Column<Row>[] = [
    { id: 'item', header: t('stock.line.item'), cell: (r) => `${r.name} (${r.sku})` },
    { id: 'place', header: t('stock.place'), cell: (r) => r.locationName },
    { id: 'qty', header: t('stock.onHand.qty'), numeric: true, cell: (r) => `${asQuantity(r.qty)} ${r.unit}` },
    { id: 'rate', header: t('reports.valuation.rate'), numeric: true, cell: (r) => rate(r.rate) },
    { id: 'value', header: t('stock.line.value'), numeric: true, cell: (r) => <Value x={r.value} /> },
  ];
  return (
    <>
      <DatesForm schema={asked} values={dates} fields={[{ name: 'asAt', label: t('reports.asAt') }]} />
      <SearchBox label={t('stock.onHand.search')} action={t('reports.show')} onSearch={setSearch} />
      {whole === undefined ? null : <ExportButton contract={stockValuationExport} filter={filter} />}
      {whole === undefined ? null : (
        <p>{dated(t('reports.valuation.total', { date: formatDate(whole.asAt) }))} <strong><Value x={whole.totals.value} /></strong></p>
      )}
      <DataTable caption={t('reports.valuation.caption')} columns={columns} rowKey={(r) => `${r.itemId}:${r.locationId}`} list={list}
        empty={t('reports.none')} />
    </>
  );
}

export default function StockValuationPage() {
  return <ReportPage title={t('reports.valuation.title')} intro={t('reports.valuation.intro')}><StockValuation /></ReportPage>;
}
