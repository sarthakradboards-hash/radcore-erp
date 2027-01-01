'use client';
// Profit by bill and by customer over two dates (RAD-169 on RAD-160's profit reports; ADR-009 §13), under reports:read:
// sales, the cost of the goods sold and the difference. Cost and profit are cost(), masked without cost:read. Every
// figure, the totals too, is the server's.
import { dateString, financialYear, formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { profitByBillContract, profitByBillExport, profitByCustomerContract, profitByCustomerExport } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ChoiceButtons } from '../../../admin/shared.tsx';
import { Value } from '../../../stock/shared.tsx';
import { ExportButton } from '../export-button.tsx';
import { DatesForm, ReportPage, useAskedDates } from '../report-frame.tsx';

const asked = z.object({ from: dateString(), to: dateString() })
  .refine((r) => r.from <= r.to, { error: t('reports.err.range'), path: ['to'] });

type Bills = z.output<typeof profitByBillContract.output>;
type Customers = z.output<typeof profitByCustomerContract.output>;
type Earned = Pick<Bills['items'][number], 'sales' | 'cost' | 'profit'>;
type Dates = z.output<typeof asked>;
type By = 'bill' | 'customer';
const PATHS = { invoices: '/sales/invoices', credit_notes: '/sales/credit-notes' } as const;

const earned = <T extends Earned>(): Column<T>[] => [
  { id: 'sales', header: t('reports.profit.sales'), numeric: true, total: (r) => r.sales, cell: (r) => formatMoney(r.sales) },
  { id: 'cost', header: t('reports.profit.cost'), numeric: true, cell: (r) => <Value x={r.cost} /> },
  { id: 'profit', header: t('reports.profit.profit'), numeric: true, cell: (r) => <Value x={r.profit} /> },
];

function Totals({ x }: { x: Earned | undefined }) {
  return x === undefined ? null : (
    <dl className="admin-facts" aria-label={t('reports.ledger.range')}>
      <dt>{t('reports.profit.sales')}</dt><dd>{formatMoney(x.sales)}</dd>
      <dt>{t('reports.profit.cost')}</dt><dd><Value x={x.cost} /></dd>
      <dt>{t('reports.profit.profit')}</dt><dd><Value x={x.profit} /></dd>
    </dl>
  );
}

function ByBill({ dates }: { dates: Dates }) {
  const maySales = useMe().permissions.includes('sales:read');
  const list = useApiList(profitByBillContract, { filter: dates });
  const number = (r: Bills['items'][number]) => r.number ?? t('books.unknown');
  const columns: Column<Bills['items'][number]>[] = [
    { id: 'date', header: t('reports.date'), cell: (r) => formatDate(r.businessDate) },
    { id: 'bill', header: t('reports.profit.bill'), cell: (r) => (maySales
      ? <Link href={`${PATHS[r.source.table]}/${r.source.id}`}>{number(r)}</Link> : number(r)) },
    { id: 'customer', header: t('reports.profit.customer'), cell: (r) => r.partyName ?? '' },
    ...earned<Bills['items'][number]>(),
  ];
  return (
    <>
      {list.pages[0] === undefined ? null : <ExportButton contract={profitByBillExport} filter={dates} />}
      <Totals x={(list.pages[0] as Bills | undefined)?.totals} />
      <DataTable caption={t('reports.profit.byBill')} columns={columns} rowKey={(r) => `${r.source.table}:${r.source.id}:${r.businessDate}:${r.cost}`} list={list}
        empty={t('reports.none')} />
    </>
  );
}

function ByCustomer({ dates }: { dates: Dates }) {
  const list = useApiList(profitByCustomerContract, { filter: dates });
  const columns: Column<Customers['items'][number]>[] = [
    { id: 'customer', header: t('reports.profit.customer'), cell: (r) => r.name },
    ...earned<Customers['items'][number]>(),
  ];
  return (
    <>
      {list.pages[0] === undefined ? null : <ExportButton contract={profitByCustomerExport} filter={dates} />}
      <Totals x={(list.pages[0] as Customers | undefined)?.totals} />
      <DataTable caption={t('reports.profit.byCustomer')} columns={columns} rowKey={(r) => r.partyId} list={list} empty={t('reports.none')} />
    </>
  );
}

function Profit() {
  const today = indiaDate(new Date());
  const dates = useAskedDates(asked, { from: financialYear(today).start, to: today });
  const [by, setBy] = useState<By>('bill');
  return (
    <>
      <ChoiceButtons<By> label={t('reports.profit.by')} value={by} onChange={setBy}
        options={[{ value: 'bill', label: t('reports.profit.byBill') }, { value: 'customer', label: t('reports.profit.byCustomer') }]} />
      <DatesForm schema={asked} values={dates} fields={[{ name: 'from', label: t('reports.from') }, { name: 'to', label: t('reports.to') }]} />
      {by === 'bill' ? <ByBill dates={dates} /> : <ByCustomer dates={dates} />}
    </>
  );
}

export default function ProfitPage() {
  return <ReportPage title={t('reports.profit.title')} intro={t('reports.profit.intro')}><Profit /></ReportPage>;
}
