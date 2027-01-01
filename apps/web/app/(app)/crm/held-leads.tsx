'use client';
// Said inside a switch-off or exit window (RAD-278, D-080): the open leads the person still owns, a link to see them, and
// handing them all on. Only for someone who may hand leads on; for anyone else the read is refused and nothing is said.
import { getHeldLeads, handOverLeads, listLeadHolders, listLeads } from '@radcore/lib-crm/contract';
import Link from 'next/link';
import { useId, useState } from 'react';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { ApiError } from '../../../lib/api-client.ts';
import { useApiMutation, useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';

const NO_ONE = 'none';

export function HeldLeads({ userId }: { userId: string | null }) {
  const may = useMe().permissions.includes('leads:write');
  const held = useApiQuery(getHeldLeads, { owner: userId ?? '' }, { enabled: may && userId !== null });
  const open = held.data?.open ?? 0;
  const holders = useApiQuery(listLeadHolders, {}, { enabled: open > 0 });
  const hand = useApiMutation(handOverLeads, { invalidates: [getHeldLeads, listLeads] });
  const [to, setTo] = useState('');
  const [said, setSaid] = useState('');
  const id = useId();
  if (held.error !== null && !(held.error instanceof ApiError && held.error.code === 'forbidden')) {
    return <p role="alert" className="kit-form-alert">{t('crm.held.unread')}</p>;
  }
  if (userId === null || open === 0) return said === '' ? null : <p role="status">{said}</p>;
  const press = () => {
    if (to === '' || hand.isPending) return;
    setSaid('');
    void hand.submit({ owner: userId, to: to === NO_ONE ? null : to }).then(
      () => setSaid(t('crm.held.done')), (e: unknown) => setSaid(e instanceof ApiError ? e.message : t('crm.held.failed')));
  };
  return (
    <>
      <p>{t('crm.held.count', { n: String(open) })} <Link href={`/crm/leads?owner=${userId}`}>{t('crm.held.see')}</Link></p>
      <div className="kit-field">
        <label htmlFor={id}>{t('crm.held.to')}</label>
        <select id={id} value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">{t('crm.held.pick')}</option>
          <option value={NO_ONE}>{t('crm.held.noOne')}</option>
          {holders.data?.items.filter((p) => p.id !== userId).map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
        </select>
      </div>
      <p><button type="button" className="kit-button" aria-disabled={to === '' || hand.isPending} onClick={press}>{t('crm.held.hand')}</button></p>
      {said === '' ? null : <p role="status">{said}</p>}
    </>
  );
}
