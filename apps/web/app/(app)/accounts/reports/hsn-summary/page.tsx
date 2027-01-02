'use client';
// The HSN summary over any dates (RAD-169 on RAD-160's hsnSummary; ADR-009 §13), under reports:read: as GSTR-1's Table
// 12 sums a month, net of credit notes. Starts on this financial year to today. Every figure is the server's.
import { dateString, financialYear, formatMoney, indiaDate } from '@radcore/lib-common';
import { hsnSummaryContract, hsnSummaryExport } from '@radcore/lib-gst/contract';
import { z } from 'zod';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { asQuantity, asWritten } from '../../../admin/decimal.ts';
import { ExportButton } from '../export-button.tsx';
import { DatesForm, Loaded, ReportPage, ReportTable, useAskedDates } from '../report-frame.tsx';

const asked = z.object({ from: dateString(), to: dateString() })
  .refine((r) => r.from <= r.to, { error: t('reports.err.range'), path: ['to'] });

type Summary = z.output<typeof hsnSummaryContract.output>;
const TAX = ['taxable', 'igst', 'cgst', 'sgst', 'cess'] as const;
const taxCells = (x: Summary['totals']) => TAX.map((k) => formatMoney(x[k]));

function HsnSummary() {
  const today = indiaDate(new Date());
  const dates = useAskedDates(asked, { from: financialYear(today).start, to: today });
  const q = useApiQuery(hsnSummaryContract, dates);
  const cols = [{ label: t('gst.r1.col.hsn') }, { label: t('reports.hsn.part') }, { label: t('gst.r1.col.uqc') },
    { label: t('gst.r1.col.rate'), numeric: true }, { label: t('gst.r1.col.qty'), numeric: true },
    ...TAX.map((k) => ({ label: t(`gst.r1.col.${k}`), numeric: true }))];
  return (
    <>
      <DatesForm schema={asked} values={dates} fields={[{ name: 'from', label: t('reports.from') }, { name: 'to', label: t('reports.to') }]} />
      <Loaded q={q}>{(r) => (
        <>
          <ExportButton contract={hsnSummaryExport} filter={dates} />
          <ReportTable caption={t('reports.hsn.title')} cols={cols}
            rows={r.rows.map((x) => ({ key: `${x.part}:${x.hsn}:${x.uqc}:${x.rate}`,
              cells: [x.hsn, t(`reports.hsn.${x.part}`), x.uqc, `${asWritten(x.rate)}%`, asQuantity(x.qty), ...taxCells(x)] }))}
            foot={[t('reports.total'), '', '', '', '', ...taxCells(r.totals)]} />
        </>
      )}</Loaded>
    </>
  );
}

export default function HsnSummaryPage() {
  return <ReportPage title={t('reports.hsn.title')} intro={t('reports.hsn.intro')}><HsnSummary /></ReportPage>;
}
