'use client';
// An account's ledger over two dates (RAD-169 on RAD-160's accountLedger; ADR-009 §13), under reports:read. The account
// is picked from the chart (journal:read) and, with the dates, is in the address.
import { dateString, financialYear, idString, indiaDate } from '@radcore/lib-common';
import { accountLedgerExport, accountLedgerContract, listAccounts } from '@radcore/lib-accounts/contract';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FailedNote } from '../../../../../components/ui/page-state.tsx';
import { SelectField } from '../../../../../components/ui/form/fields.tsx';
import { useApiList, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { LedgerView } from '../ledger-view.tsx';
import { ExportButton } from '../export-button.tsx';
import { accountName, DatesForm, ReportPage, useAskedDates } from '../report-frame.tsx';

const asked = z.object({ accountId: z.string().min(1, t('reports.err.noAccount')).pipe(idString()), from: dateString(), to: dateString() })
  .refine((r) => r.from <= r.to, { error: t('reports.err.range'), path: ['to'] });

function AccountLedger() {
  const mayChart = useMe().permissions.includes('journal:read');
  const chart = useApiQuery(listAccounts, {}, { enabled: mayChart });
  const today = indiaDate(new Date());
  // No account until one is asked for: the empty id never passes the schema, so the address falls back to this.
  const dates = useAskedDates(asked, { accountId: '', from: financialYear(today).start, to: today });
  const list = useApiList(accountLedgerContract, { filter: dates }, { enabled: dates.accountId !== '' });
  const chosen = chart.data?.items.find((a) => a.id === dates.accountId);
  if (!mayChart) return <p>{t('reports.ledger.needsChart')}</p>;
  if (chart.data === undefined && chart.error !== null) return <FailedNote error={chart.error} retry={chart.refetch} />;
  // The select takes its value once its options are there.
  if (chart.data === undefined) return <p>{t('loading')}</p>;
  return (
    <>
      <DatesForm schema={asked} values={dates} fields={[{ name: 'from', label: t('reports.from') }, { name: 'to', label: t('reports.to') }]}>
        <SelectField name="accountId" label={t('reports.account')} placeholder={t('reports.ledger.pickAccount')}
          options={chart.data.items.map((a) => ({ value: a.id, label: accountName(a) }))} />
      </DatesForm>
      {dates.accountId === '' ? null
        : <LedgerView caption={t('reports.ledger.caption', { name: chosen === undefined ? '' : accountName(chosen) })} list={list}
          exporting={<ExportButton contract={accountLedgerExport} filter={dates} />} />}
    </>
  );
}

export default function AccountLedgerPage() {
  return <ReportPage title={t('reports.ledger.title')} intro={t('reports.ledger.intro')}><AccountLedger /></ReportPage>;
}
