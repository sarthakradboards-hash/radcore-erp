'use client';
// The cash book and the bank books (RAD-169 on RAD-160's cashBook; ADR-009 §13), under reports:read: a money account's
// ledger, each line with its entry's other side. The account is picked from the money accounts (money_accounts:read).
import { dateString, financialYear, idString, indiaDate } from '@radcore/lib-common';
import { cashBookExport, cashBookContract, listMoneyAccounts } from '@radcore/lib-accounts/contract';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FailedNote } from '../../../../../components/ui/page-state.tsx';
import { SelectField } from '../../../../../components/ui/form/fields.tsx';
import { ApiError } from '../../../../../lib/api-client.ts';
import { useApiList, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { LedgerView } from '../ledger-view.tsx';
import { ExportButton } from '../export-button.tsx';
import { DatesForm, ReportPage, useAskedDates } from '../report-frame.tsx';

const asked = z.object({ accountId: z.string().min(1, t('reports.err.noAccount')).pipe(idString()), from: dateString(), to: dateString() })
  .refine((r) => r.from <= r.to, { error: t('reports.err.range'), path: ['to'] });

function CashBook() {
  const may = useMe().permissions.includes('money_accounts:read');
  const money = useApiQuery(listMoneyAccounts, {}, { enabled: may });
  const today = indiaDate(new Date());
  const dates = useAskedDates(asked, { accountId: '', from: financialYear(today).start, to: today });
  const list = useApiList(cashBookContract, { filter: dates }, { enabled: dates.accountId !== '' });
  if (!may) return <p>{t('reports.cash.needsAccounts')}</p>;
  if (money.data === undefined && money.error !== null) return <FailedNote error={money.error} retry={money.refetch} />;
  // The select takes its value once its options are there.
  if (money.data === undefined) return <p>{t('loading')}</p>;
  const chosen = money.data.items.find((a) => a.id === dates.accountId);
  return (
    <>
      {/* An address's account that isn't money's has no option: the box then asks for one rather than showing blank. */}
      <DatesForm schema={asked} values={chosen === undefined ? { ...dates, accountId: '' } : dates} fields={[{ name: 'from', label: t('reports.from') }, { name: 'to', label: t('reports.to') }]}>
        <SelectField name="accountId" label={t('reports.account')} placeholder={t('reports.ledger.pickAccount')}
          options={money.data.items.map((a) => ({ value: a.id, label: a.name }))} />
      </DatesForm>
      {dates.accountId === '' ? null
        // An address can name any account; the server refuses one money doesn't move through.
        : list.error instanceof ApiError && list.error.code === 'not_money_account'
        ? <p role="alert" className="kit-form-alert">{t('reports.cash.notMoney')}</p>
        : <LedgerView caption={t('reports.ledger.caption', { name: chosen?.name ?? '' })} list={list} withOtherSide
          exporting={<ExportButton contract={cashBookExport} filter={dates} />} />}
    </>
  );
}

export default function CashBookPage() {
  return <ReportPage title={t('reports.cash.title')} intro={t('reports.cash.intro')}><CashBook /></ReportPage>;
}
