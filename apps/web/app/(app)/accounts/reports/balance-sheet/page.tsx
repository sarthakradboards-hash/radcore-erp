'use client';
// The balance sheet as at a date (RAD-169 on RAD-160; ADR-009 §13), under reports:read. Every figure is the server's.
import { dateString, formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { balanceSheetExport, balanceSheetContract } from '@radcore/lib-accounts/contract';
import { z } from 'zod';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ExportButton } from '../export-button.tsx';
import { accountName, DatesForm, Loaded, ReportPage, ReportTable, useAskedDates } from '../report-frame.tsx';

const asked = z.object({ asAt: dateString() });

function BalanceSheet() {
  const dates = useAskedDates(asked, { asAt: indiaDate(new Date()) });
  const q = useApiQuery(balanceSheetContract, dates);
  return (
    <>
      <DatesForm schema={asked} values={dates} fields={[{ name: 'asAt', label: t('reports.asAt') }]} />
      <Loaded q={q}>{(r) => (
        <>
          <ExportButton contract={balanceSheetExport} filter={dates} />
          {(['assets', 'liabilities', 'equity'] as const).map((part) => (
            <ReportTable key={part} caption={t(`reports.bs.${part}`, { date: formatDate(r.asAt) })}
              cols={[{ label: t('reports.account') }, { label: t('reports.amount'), numeric: true }]}
              rows={r[part].map((a) => ({ key: a.accountId, cells: [accountName(a), formatMoney(a.amount)] }))}
              foot={[t('reports.total'), formatMoney(r.totals[part])]} />
          ))}
          <p>{t('reports.bs.notClosed', { amount: formatMoney(r.totals.profitNotClosed) })}</p>
          <p>{t('reports.bs.note')}</p>
        </>
      )}</Loaded>
    </>
  );
}

export default function BalanceSheetPage() {
  return <ReportPage title={t('reports.bs.title')} intro={t('reports.bs.intro')}><BalanceSheet /></ReportPage>;
}
