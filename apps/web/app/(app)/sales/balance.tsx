'use client';
// What a customer owes, shown before a sale is committed: the quick bill's customer and a delivery's Validate dialog.
import { getPartyStatement } from '@radcore/lib-accounts/contract';
import { dec, formatMoney, indiaDate } from '@radcore/lib-common';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';

/** What the named customer owes today, from To collect's statement (receivables:read); a person without that key sees nothing of it.
 * What a customer may owe is the server's to judge when the document is saved. */
export function Balance({ partyId }: { partyId: string }) {
  const may = useMe().permissions.includes('receivables:read');
  const today = indiaDate(new Date());
  const owed = useApiQuery(getPartyStatement, { id: partyId, from: today, to: today }, { enabled: may && partyId !== '' }).data?.toCollect;
  if (!may || owed === undefined) return null;
  if (dec(owed.outstanding).lt(0)) return <p>{t('sales.quick.balance.credit', { amount: formatMoney(dec(owed.outstanding).neg().toString()) })}</p>;
  if (!dec(owed.outstanding).gt(0)) return <p>{t('sales.quick.balance.none')}</p>;
  return (
    <p>
      {t('sales.quick.balance.owes', { outstanding: formatMoney(owed.outstanding) })}
      {dec(owed.overdue).gt(0) ? ` ${t('sales.quick.balance.overdue', { overdue: formatMoney(owed.overdue) })}` : ''}
    </p>
  );
}
