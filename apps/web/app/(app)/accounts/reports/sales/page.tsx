'use client';
// The sales report (D-094) over two dates, under reports:read: sales by product, salesperson, channel or store, and money
// received by account. Cost and profit are cost(), masked without cost:read. Every figure is the server's.
import { asQuantity, dateString, formatMoney, indiaDate } from '@radcore/lib-common';
import { SALES_BY, salesByContract, salesByExport } from '@radcore/lib-sales/contract';
import { useSearchParams } from 'next/navigation';
import { z } from 'zod';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ChoiceButtons } from '../../../admin/shared.tsx';
import { Value } from '../../../stock/shared.tsx';
import { ExportButton } from '../export-button.tsx';
import { DatesForm, Loaded, ReportPage, ReportTable, useAskedDates } from '../report-frame.tsx';

const asked = z.object({ from: dateString(), to: dateString() })
  .refine((r) => r.from <= r.to, { error: t('reports.err.range'), path: ['to'] });

type By = (typeof SALES_BY)[number];
type Report = z.output<typeof salesByContract.output>;

function Figures({ by, data }: { by: By; data: Report }) {
  const product = by === 'product';
  const paid = by === 'payment';
  const cells = (r: Report['totals'], qty: string | null) => [
    ...(product ? [qty === null ? '' : asQuantity(qty)] : []),
    formatMoney(r.amount),
    ...(paid ? [] : [<Value key="cost" x={r.cost} />, <Value key="profit" x={r.profit} />]),
  ];
  const cols = [
    { label: t(`reports.sales.${by}`) },
    ...(product ? [{ label: t('reports.sales.qty'), numeric: true }] : []),
    { label: t(paid ? 'reports.sales.received' : 'reports.sales.amount'), numeric: true },
    ...(paid ? [] : [{ label: t('reports.profit.cost'), numeric: true }, { label: t('reports.profit.profit'), numeric: true }]),
  ];
  return (
    <ReportTable caption={t('reports.sales.title')} cols={cols}
      rows={data.rows.map((r) => ({ key: r.key, cells: [r.name, ...cells(r, r.qty)] }))}
      foot={[t('reports.sales.total'), ...cells(data.totals, null)]} />
  );
}

function Sales() {
  const today = indiaDate(new Date());
  const dates = useAskedDates(asked, { from: `${today.slice(0, 7)}-01`, to: today });
  // Kept in the address with the dates, so a reload and Back return to the same grouping.
  const router = useRouter();
  const params = useSearchParams();
  const by = SALES_BY.find((b) => b === params.get('by')) ?? 'product';
  const setBy = (b: By) => router.replace(`?${new URLSearchParams({ ...Object.fromEntries(params), by: b }).toString()}`);
  const filter = { by, ...dates };
  const q = useApiQuery(salesByContract, filter);
  return (
    <>
      <ChoiceButtons<By> label={t('reports.sales.by')} value={by} onChange={setBy}
        options={SALES_BY.map((value) => ({ value, label: t(`reports.sales.${value}`) }))} />
      <DatesForm schema={asked} values={dates} fields={[{ name: 'from', label: t('reports.from') }, { name: 'to', label: t('reports.to') }]} />
      {q.data === undefined ? null : <ExportButton contract={salesByExport} filter={filter} />}
      <Loaded q={q}>{(data) => <Figures by={by} data={data} />}</Loaded>
    </>
  );
}

export default function SalesReportPage() {
  return <ReportPage title={t('reports.sales.title')} intro={t('reports.sales.intro')}><Sales /></ReportPage>;
}
