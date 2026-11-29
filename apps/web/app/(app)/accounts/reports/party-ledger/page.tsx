'use client';
// A party's ledger over two dates (RAD-169 on RAD-160's partyLedger; ADR-009 §13), under reports:read: its lines on
// every account. The party is picked by name (parties:read) and, with the dates, is in the address.
import { dateString, financialYear, idString, indiaDate } from '@radcore/lib-common';
import { partyLedgerExport, getParty, listParties, partyLedgerContract } from '@radcore/lib-accounts/contract';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { useApiList, useApiQuery, useApiSearch } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { PickedField } from '../../../sales/picked-field.tsx';
import { LedgerView } from '../ledger-view.tsx';
import { ExportButton } from '../export-button.tsx';
import { DatesForm, ReportPage, useAskedDates } from '../report-frame.tsx';

const asked = z.object({ partyId: z.string().min(1, t('reports.err.noParty')).pipe(idString()), from: dateString(), to: dateString() })
  .refine((r) => r.from <= r.to, { error: t('reports.err.range'), path: ['to'] });

const useParties = (query: string) => useApiSearch(listParties, query);

function PartyLedger() {
  const mayParties = useMe().permissions.includes('parties:read');
  const today = indiaDate(new Date());
  const dates = useAskedDates(asked, { partyId: '', from: financialYear(today).start, to: today });
  const picked = dates.partyId !== '';
  // The address holds the id; its name comes from the party itself.
  const party = useApiQuery(getParty, { id: dates.partyId }, { enabled: mayParties && picked });
  const list = useApiList(partyLedgerContract, { filter: dates }, { enabled: picked });
  if (!mayParties) return <p>{t('reports.ledger.needsParties')}</p>;
  return (
    <>
      <DatesForm schema={asked} values={dates} fields={[{ name: 'from', label: t('reports.from') }, { name: 'to', label: t('reports.to') }]}>
        <PickedField<{ id: string; name: string }> name="partyId" label={t('reports.ledger.party')} initial={party.data ?? null}
          useSearch={useParties} optionLabel={(p) => p.name} />
      </DatesForm>
      {!picked ? null : <LedgerView caption={t('reports.ledger.caption', { name: party.data?.name ?? '' })} list={list} withAccount
        exporting={<ExportButton contract={partyLedgerExport} filter={dates} />} />}
    </>
  );
}

export default function PartyLedgerPage() {
  return <ReportPage title={t('reports.party.title')} intro={t('reports.party.intro')}><PartyLedger /></ReportPage>;
}
