'use client';
// Profit and loss between two dates (RAD-169 on RAD-160; ADR-009 §13), under reports:read. Starts on this financial year
// to today. Every figure, the profit too, is the server's.
import { financialYear, formatMoney, indiaDate } from '@radcore/lib-common';
import { profitAndLossExport, profitAndLossContract } from '@radcore/lib-accounts/contract';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ExportButton } from '../export-button.tsx';
import { accountName, DatesForm, Loaded, ReportPage, ReportTable, useAskedDates } from '../report-frame.tsx';

// The server refuses it too (from_after_to); said on the box, before anything is asked.
const asked = profitAndLossContract.input.refine((r) => r.from <= r.to, { error: t('reports.err.range'), path: ['to'] });

function ProfitAndLoss() {
  const today = indiaDate(new Date());
  const dates = useAskedDates(asked, { from: financialYear(today).start, to: today });
  const q = useApiQuery(profitAndLossContract, dates);
  return (
    <>
      <DatesForm schema={asked} values={dates}
        fields={[{ name: 'from', label: t('reports.from') }, { name: 'to', label: t('reports.to') }]} />
      <Loaded q={q}>{(r) => (
        <>
          <ExportButton contract={profitAndLossExport} filter={dates} />
          {(['income', 'expenses'] as const).map((part) => (
            <ReportTable key={part} caption={t(`reports.pl.${part}`)}
              cols={[{ label: t('reports.account') }, { label: t('reports.amount'), numeric: true }]}
              rows={r[part].map((a) => ({ key: a.accountId, cells: [accountName(a), formatMoney(a.amount)] }))}
              foot={[t('reports.total'), formatMoney(r.totals[part])]} />
          ))}
          <p>{t('reports.pl.profit', { amount: formatMoney(r.totals.profit) })}</p>
        </>
      )}</Loaded>
    </>
  );
}

export default function ProfitAndLossPage() {
  return <ReportPage title={t('reports.pl.title')} intro={t('reports.pl.intro')}><ProfitAndLoss /></ReportPage>;
}
