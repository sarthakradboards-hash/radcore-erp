'use client';
// Said inside a switch-off or exit window (RAD-278, D-080): the open leads the person still owns, a link to see them, and
// who to hand them all to. The window's own button does it: `handOn` runs first, so a choice is never lost. Only for someone who may hand leads on; for anyone else the read is refused and nothing is said.
import { getHeldLeads, handOverLeads, listLeadHolders, listLeads } from '@radcore/lib-crm/contract';
import Link from 'next/link';
import { useId, useState } from 'react';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { ApiError } from '../../../lib/api-client.ts';
import { useApiMutation, useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';

const NO_ONE = 'none';

export function useHeldLeads(userId: string | null) {
  const may = useMe().permissions.includes('leads:write');
  const held = useApiQuery(getHeldLeads, { owner: userId ?? '' }, { enabled: may && userId !== null });
  const open = held.data?.open ?? 0;
  const holders = useApiQuery(listLeadHolders, {}, { enabled: open > 0 });
  const hand = useApiMutation(handOverLeads, { invalidates: [getHeldLeads, listLeads] });
  // The choice belongs to one person: another person's window starts with none.
  const [choice, setChoice] = useState({ of: '', to: '' });
  const to = choice.of === userId ? choice.to : '';
  // Whose leads have moved: if the switch-off or exit is then refused, the window says so.
  const [moved, setMoved] = useState('');
  const id = useId();
  const handOn = async () => {
    if (userId === null || to === '') return;
    await hand.submit({ owner: userId, to: to === NO_ONE ? null : to });
    setMoved(userId);
  };
  const unread = (text: string) => <p role="alert" className="kit-form-alert">{text}</p>;
  let block = null;
  if (held.error !== null && !(held.error instanceof ApiError && held.error.code === 'forbidden')) block = unread(t('crm.held.unread'));
  else if (userId !== null && open > 0) {
    block = (
      <>
        <p>{t('crm.held.count', { n: String(open) })} <Link href={`/crm/leads?owner=${userId}`}>{t('crm.held.see')}</Link></p>
        {holders.error === null ? null : unread(t('crm.held.noPeople'))}
        <div className="kit-field">
          <label htmlFor={id}>{t('crm.held.to')}</label>
          <p id={`${id}-hint`} className="kit-field-hint">{t('crm.held.when')}</p>
          <select id={id} aria-describedby={`${id}-hint`} value={to} onChange={(e) => setChoice({ of: userId, to: e.target.value })}>
            <option value="">{t('crm.held.keep')}</option>
            <option value={NO_ONE}>{t('crm.held.noOne')}</option>
            {holders.data?.items.filter((p) => p.id !== userId).map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
          </select>
        </div>
      </>
    );
  }
  else if (userId !== null && moved === userId) block = <p role="status">{t('crm.held.done')}</p>;
  return { block, handOn };
}
