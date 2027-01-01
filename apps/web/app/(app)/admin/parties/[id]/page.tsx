'use client';
// One party (RAD-99 on RAD-90's contracts): its details, contact details masked without parties:contact (RAD-40), and
// its credit terms, on the record layout (FormView). parties:write edits its own fields in a dialog and switches it off or back on (never deleted); a masked
// contact field stays read-only and is never sent. Credit days and limit are set only with parties:manage, which needs
// the second sign-in factor, and take a reason (setPartyCredit is the only way to set them).
import { BUYS_FROM_KINDS, getParty, getPartyMerges, findParties, setPartyCredit, updateParty } from '@radcore/lib-accounts/contract';
import { formatMoney } from '@radcore/lib-common';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { TextAreaField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { FormView } from '../../../../../components/ui/record/form-view.tsx';
import { Pii } from '../../../../../components/ui/masked.tsx';
import { Missing } from '../../../../../components/ui/record/record.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ConfirmDialog, MESSAGES } from '../../shared.tsx';
import { editPartySchema, kindsText, PARTY_MESSAGES, PartyFields, partyStateName } from '../party-fields.tsx';
import { PartyBalance, PartyHistory } from './history.tsx';
import { PartyMergeDialog } from './party-merge.tsx';
import { PartyTds } from './party-tds.tsx';
import { PartyPriceList } from './price-list.tsx';

const credit = setPartyCredit.input.shape;
// Empty boxes are "no credit" (the contract's null); days are typed as text and sent as a whole number.
const creditSchema = z.object({
  creditDays: z.string().trim().transform((s) => (s === '' ? null : Number(s))).pipe(credit.creditDays),
  creditLimit: z.string().trim().transform((s) => (s === '' ? null : s)).pipe(credit.creditLimit),
  reason: credit.reason,
});
// What PartyHistory's tabs are read with (history.tsx): with none of them there is no History tab.
const HISTORY: readonly string[] = ['sales:read', 'bookings:read', 'jobs:read', 'payments:read', 'purchasing:read'];
const plain = (v: unknown) => (v === null ? '' : v); // a masked value stays as it came, for MaskedField

export default function PartyPage() {
  const { id } = useParams<{ id: string }>();
  const { permissions } = useMe();
  const mayWrite = permissions.includes('parties:write');
  const mayManage = permissions.includes('parties:manage');
  const q = useApiQuery(getParty, { id });
  const refresh = { invalidates: [getParty, findParties] };
  const save = useApiMutation(updateParty, refresh);
  const setCredit = useApiMutation(setPartyCredit, refresh);
  const [dialog, setDialog] = useState<'edit' | 'credit' | 'toggle' | 'merge' | null>(null);
  const mergesRead = useApiQuery(getPartyMerges, { id });
  const merges = mergesRead.data;
  const shut = (open: boolean) => { if (!open) setDialog(null); };
  const p = q.data;

  if (q.data === undefined && q.error !== null) return <Missing back={<p><Link href="/admin/parties">{t('admin.parties.back')}</Link></p>} text={t('admin.parties.missing')} error={q.error} retry={q.refetch} />;
  if (p === undefined) return <p>{t('loading')}</p>;
  const address = [p.addressLine1, p.addressLine2, p.city, p.pincode].filter((v) => v !== null);
  const ship = [p.shipAddressLine1, p.shipAddressLine2, p.shipCity, p.shipPincode].filter((v) => v !== null);
  const bought = p.kinds.some((k) => (BUYS_FROM_KINDS as readonly string[]).includes(k));

  const merged = merges?.into ?? null;
  // Each record merged into this one keeps its own balance, statement and history, shown here too (D-073).
  const history = (
    <>
      <PartyHistory partyId={p.id} bought={bought} />
      {(merges?.from ?? []).map((m) => (
        <div key={m.id}>
          <PartyHistory partyId={m.id} bought={false} heading={t('admin.parties.also', { name: m.name })} />
          <PartyBalance partyId={m.id} bought={false} />
        </div>
      ))}
    </>
  );
  const toggle = { label: t(p.active ? 'admin.locations.switchOff' : 'admin.locations.switchOn'), onSelect: () => setDialog('toggle') };
  const merge = { label: t(merged === null ? 'admin.parties.merge' : 'admin.parties.unmerge'), onSelect: () => setDialog('merge') };
  const tabs = [
    ...(permissions.some((k) => HISTORY.includes(k) && (bought || k !== 'purchasing:read')) ? [{ key: 'history', label: t('admin.parties.history'), content: history }] : []),
    ...(permissions.includes('prices:read') ? [{ key: 'prices', label: t('admin.parties.priceList'), content: <PartyPriceList partyId={p.id} partyName={p.name} /> }] : []),
    // TDS is deducted from whom we buy from.
    ...(permissions.includes('tds:read') && bought ? [{ key: 'tds', label: t('books.partyTds.title'), content: <PartyTds partyId={p.id} />, keep: true as const }] : []),
  ];
  return (
    <>
      <FormView
        actions={(
          <>
            {mayManage ? <button type="button" className="kit-button" onClick={() => setDialog('credit')}>{t('admin.parties.credit')}</button> : null}
            {mayWrite ? <button type="button" className="kit-button kit-button-primary" onClick={() => setDialog('edit')}>{t('admin.parties.editButton')}</button> : null}
          </>
        )}
        // A merged record is switched on only by undoing the merge. A supplier can't be merged.
        more={[...(mayWrite && merges !== undefined && merged === null ? [toggle] : []),
          ...(mayManage && merges !== undefined && !p.kinds.includes('supplier') ? [merge] : [])]}
        badge={t(p.active ? 'admin.locations.active' : 'admin.locations.inactive')}
        status={null}
        title={p.name}
        fields={(
          <>
          {mergesRead.error === null ? null : <Missing level={2} back={null} text={t('admin.parties.merges.failed')} error={mergesRead.error} retry={mergesRead.refetch} />}
          {merged === null ? null : <p>{t('admin.parties.mergedInto')} <Link href={`/admin/parties/${merged.id}`}>{merged.name}</Link></p>}
          <dl className="admin-facts" aria-label={t('admin.parties.facts')}>
            <dt>{t('admin.parties.kinds')}</dt><dd>{kindsText(p.kinds)}</dd>
            <dt>{t('admin.parties.gstin')}</dt><dd>{p.gstin ?? t('admin.parties.unregistered')}</dd>
            <dt>{t('admin.parties.pan')}</dt><dd>{p.pan ?? t('admin.items.none')}</dd>
            <dt>{t('admin.parties.state')}</dt><dd>{partyStateName(p.stateCode)} ({p.stateCode})</dd>
            {p.overseas ? <><dt>{t('admin.parties.country')}</dt><dd>{p.country ?? t('admin.items.none')}</dd>
              <dt>{t('admin.parties.currency')}</dt><dd>{p.currency ?? t('admin.items.none')}</dd></> : null}
            <dt>{t('admin.parties.composition')}</dt><dd>{t(p.composition ? 'admin.parties.yes' : 'admin.parties.no')}</dd>
            <dt>{t('admin.parties.phone')}</dt><dd><Pii value={p.phone ?? t('admin.items.none')} /></dd>
            <dt>{t('admin.parties.email')}</dt><dd><Pii value={p.email ?? t('admin.items.none')} /></dd>
            <dt>{t('admin.parties.address')}</dt>
            <dd>{address.length === 0 ? t('admin.items.none') : address.map((v, n) => <span key={n}>{n > 0 ? ', ' : null}<Pii value={v} /></span>)}</dd>
            <dt>{t('admin.parties.ship')}</dt>
            <dd>{p.shipStateCode === null ? t('admin.parties.ship.same')
              : <>{ship.map((v, n) => <span key={n}><Pii value={v} />, </span>)}{partyStateName(p.shipStateCode)} ({p.shipStateCode})</>}</dd>
            <dt>{t('admin.parties.creditDays')}</dt><dd>{p.creditDays === null ? t('admin.parties.noCredit') : t('admin.parties.days', { n: String(p.creditDays) })}</dd>
            <dt>{t('admin.parties.creditLimit')}</dt><dd>{p.creditLimit === null ? t('admin.parties.noCredit') : formatMoney(p.creditLimit)}</dd>
            <dt>{t('admin.locations.col.status')}</dt><dd>{t(p.active ? 'admin.locations.active' : 'admin.locations.inactive')}</dd>
          </dl>
            <PartyBalance partyId={p.id} bought={bought} />
          </>
        )}
        tabsLabel={t('admin.parties.facts')}
        tabs={tabs} />

      {dialog === 'edit' ? (
        <FormDialog onOpenChange={shut} title={t('admin.parties.edit')} schema={editPartySchema} messages={PARTY_MESSAGES}
          defaultValues={{
            name: p.name, kinds: p.kinds, gstin: p.gstin ?? '', pan: p.pan ?? '', stateCode: p.stateCode, composition: p.composition, overseas: p.overseas, country: p.country ?? '', currency: p.currency ?? '',
            phone: plain(p.phone), email: plain(p.email), addressLine1: plain(p.addressLine1), addressLine2: plain(p.addressLine2),
            city: plain(p.city), pincode: plain(p.pincode),
            shipAddressLine1: plain(p.shipAddressLine1), shipAddressLine2: plain(p.shipAddressLine2), shipCity: plain(p.shipCity),
            shipPincode: plain(p.shipPincode), shipStateCode: p.shipStateCode ?? '',
            // A masked contact field holds the server's { masked }, which MaskedField shows and the form never sends.
          } as unknown as z.input<typeof editPartySchema>}
          cancel={t('admin.cancel')} action={t('admin.parties.save')}
          onSubmit={async (v) => { await save.submit({ id: p.id, ...v }); setDialog(null); later(t('admin.parties.saved')); }}>
          <PartyFields />
        </FormDialog>
      ) : null}

      <ConfirmDialog open={dialog === 'toggle'} onOpenChange={shut}
        title={t(p.active ? 'admin.parties.switchOff.title' : 'admin.parties.switchOn.title', { name: p.name })}
        body={t(p.active ? 'admin.parties.switchOff.body' : 'admin.parties.switchOn.body')}
        action={t(p.active ? 'admin.locations.switchOff' : 'admin.locations.switchOn')}
        done={t(p.active ? 'admin.parties.switchedOff' : 'admin.parties.switchedOn', { name: p.name })}
        onConfirm={async () => { await save.submit({ id: p.id, active: !p.active }); }} />

      {dialog === 'merge' ? <PartyMergeDialog id={p.id} name={p.name} undo={merged !== null} onOpenChange={shut} /> : null}

      {dialog === 'credit' ? (
        <FormDialog onOpenChange={shut} title={t('admin.parties.credit')} description={t('admin.parties.credit.hint')} schema={creditSchema} messages={MESSAGES}
          defaultValues={{ creditDays: p.creditDays === null ? '' : String(p.creditDays), creditLimit: p.creditLimit ?? '', reason: '' }}
          cancel={t('admin.cancel')} action={t('admin.parties.credit.save')}
          onSubmit={async (v) => { await setCredit.submit({ id: p.id, ...v }); setDialog(null); later(t('admin.parties.credit.saved')); }}>
          <TextField name="creditDays" label={t('admin.parties.creditDays')} hint={t('admin.parties.creditDays.hint')} inputMode="numeric" autoComplete="off" />
          <TextField name="creditLimit" label={t('admin.parties.creditLimit.field')} hint={t('admin.parties.creditLimit.hint')} inputMode="decimal" autoComplete="off" />
          <TextAreaField name="reason" label={t('admin.reason')} />
        </FormDialog>
      ) : null}
    </>
  );
}
