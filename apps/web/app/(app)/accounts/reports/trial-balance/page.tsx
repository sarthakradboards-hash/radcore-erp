'use client';
// The trial balance as at a date (RAD-169 on RAD-160; ADR-009 §13), under reports:read. The totals are the server's.
import { dateString, dec, formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { trialBalanceContract } from '@radcore/lib-accounts/contract';
import { z } from 'zod';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { accountName, DatesForm, Loaded, ReportPage, ReportTable, useAskedDates } from '../report-frame.tsx';

const asked = z.object({ asAt: dateString() });
// A balance is on one side only; the other cell stays empty.
const side = (m: string) => (dec(m).isZero() ? '' : formatMoney(m));

function TrialBalance() {
  const dates = useAskedDates(asked, { asAt: indiaDate(new Date()) });
  const q = useApiQuery(trialBalanceContract, dates);
  return (
    <>
      <DatesForm schema={asked} values={dates} fields={[{ name: 'asAt', label: t('reports.asAt') }]} />
      <Loaded q={q}>{(r) => (
        <ReportTable caption={t('reports.trial.caption', { date: formatDate(r.asAt) })}
          cols={[{ label: t('reports.account') }, { label: t('reports.debit'), numeric: true }, { label: t('reports.credit'), numeric: true }]}
          rows={r.accounts.map((a) => ({ key: a.accountId, cells: [accountName(a), side(a.debit), side(a.credit)] }))}
          foot={[t('reports.total'), formatMoney(r.totals.debit), formatMoney(r.totals.credit)]} />
      )}</Loaded>
    </>
  );
}

export default function TrialBalancePage() {
  return <ReportPage title={t('reports.trial.title')} intro={t('reports.trial.intro')}><TrialBalance /></ReportPage>;
}
