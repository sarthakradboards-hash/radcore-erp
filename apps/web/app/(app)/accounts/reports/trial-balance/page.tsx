'use client';
// The trial balance as at a date (RAD-169 on RAD-160; ADR-009 §13), under reports:read. The totals are the server's.
import { dateString, financialYear, formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { trialBalanceExport, trialBalanceContract } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ExportButton } from '../export-button.tsx';
import { accountName, DatesForm, Loaded, ReportPage, ReportTable, side, useAskedDates } from '../report-frame.tsx';

const asked = z.object({ asAt: dateString() });

function TrialBalance() {
  // The ledger picks its account from the chart, which needs journal:read.
  const mayLedger = useMe().permissions.includes('journal:read');
  const dates = useAskedDates(asked, { asAt: indiaDate(new Date()) });
  const q = useApiQuery(trialBalanceContract, dates);
  return (
    <>
      <DatesForm schema={asked} values={dates} fields={[{ name: 'asAt', label: t('reports.asAt') }]} />
      <Loaded q={q}>{(r) => (
        <>
          <ExportButton contract={trialBalanceExport} filter={dates} />
          <ReportTable caption={t('reports.trial.caption', { date: formatDate(r.asAt) })}
            cols={[{ label: t('reports.account') }, { label: t('reports.debit'), numeric: true }, { label: t('reports.credit'), numeric: true }]}
            rows={r.accounts.map((a) => ({ key: a.accountId, cells: [!mayLedger ? accountName(a) : (
              // This year's lines up to the balance's date.
              <Link href={`/accounts/reports/ledger?accountId=${a.accountId}&from=${financialYear(r.asAt).start}&to=${r.asAt}`}>{accountName(a)}</Link>
            ), side(a.debit), side(a.credit)] }))}
            foot={[t('reports.total'), formatMoney(r.totals.debit), formatMoney(r.totals.credit)]} />
        </>
      )}</Loaded>
    </>
  );
}

export default function TrialBalancePage() {
  return <ReportPage title={t('reports.trial.title')} intro={t('reports.trial.intro')}><TrialBalance /></ReportPage>;
}
