'use client';
// Parties (RAD-99 on RAD-90's contracts): everyone RadCore sells to or buys from, a page at a time, searched by name
// or GSTIN and filtered by kind and by in use or switched off. Contact details show masked to a person without
// parties:contact (RAD-40's <Pii>). parties:write adds a party (then opens it); its page edits it and sets credit.
import { createParty, findParties, PARTY_KINDS } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import { useRouter } from '../../../../components/ui/page-router.ts';
import { useState } from 'react';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { PageHead } from '../../../../components/ui/page/page-head.tsx';
import { SearchBox } from '../../../../components/ui/form/search-box.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { Pii } from '../../../../components/ui/masked.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList, useApiMutation } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ChoiceSelect } from '../shared.tsx';
import type { Party } from '../types.ts';
import { kindsText, newPartySchema, PARTY_MESSAGES, PartyFields, partyStateName } from './party-fields.tsx';

type Kind = (typeof PARTY_KINDS)[number];
type Show = 'active' | 'inactive' | 'all';

const columns: Column<Party>[] = [
  { id: 'name', header: t('admin.parties.name'), cell: (p) => <Link href={`/admin/parties/${p.id}`}>{p.name}</Link> },
  { id: 'kinds', header: t('admin.parties.kinds'), cell: (p) => kindsText(p.kinds) },
  { id: 'gstin', minor: true, header: t('admin.parties.gstin'), cell: (p) => p.gstin ?? t('admin.parties.unregistered') },
  { id: 'state', minor: true, header: t('admin.parties.state'), cell: (p) => partyStateName(p.stateCode) },
  { id: 'phone', minor: true, header: t('admin.parties.phone'), cell: (p) => <Pii value={p.phone ?? ''} /> },
  { id: 'city', minor: true, header: t('admin.parties.city'), cell: (p) => <Pii value={p.city ?? ''} /> },
  { id: 'status', header: t('admin.locations.col.status'), cell: (p) => t(p.active ? 'admin.locations.active' : 'admin.locations.inactive'),
    badge: (p) => (p.active ? 'ok' : 'neutral') },
];

/** The dialog's button goes with this page, and the keyboard with it: the new party's heading takes it once it has loaded. */
const headingWhenShown = (name: string, tries = 100) => setTimeout(() => {
  const h = document.querySelector<HTMLElement>('#main h1');
  if (h?.textContent?.trim() !== name) { if (tries > 0) headingWhenShown(name, tries - 1); return; }
  // Only if nothing else has it: the person may have moved on (WebKit leaves it on `main`).
  const at = document.activeElement;
  if (at === document.body || at?.id === 'main') { h.tabIndex = -1; h.focus(); }
}, 100);

export default function PartiesPage() {
  const mayWrite = useMe().permissions.includes('parties:write');
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<Kind | 'all'>('all');
  const [show, setShow] = useState<Show>('active');
  const list = useApiList(findParties, { filter: {
    ...(search === '' ? {} : { search }), ...(kind === 'all' ? {} : { kind }), ...(show === 'all' ? {} : { active: show === 'active' }),
  } });
  const [adding, setAdding] = useState(false);
  const add = useApiMutation(createParty, { invalidates: [findParties] });
  const router = useRouter();

  return (
    <>
      <PageHead title={t('admin.parties.title')} intro={t('admin.parties.intro')}
        actions={mayWrite ? (
          <button type="button" className="kit-button kit-button-primary" onClick={() => setAdding(true)}>{t('admin.parties.add')}</button>
        ) : null} />
      <DataTable main rowFilter={false} filtersOn={search !== '' || kind !== 'all' || show !== 'active'} caption={t('admin.parties.title')} columns={columns} rowKey={(p) => p.id} list={list} empty={t('admin.parties.empty')}
        tools={<>
          <SearchBox compact label={t('admin.parties.search')} action={t('admin.audit.apply')} onSearch={setSearch} />
          <ChoiceSelect<Kind | 'all'> label={t('admin.parties.kinds')} value={kind} onChange={setKind} options={[
            { value: 'all', label: t('admin.locations.all') },
            ...PARTY_KINDS.map((k) => ({ value: k, label: t(`admin.parties.kind.${k}`) })),
          ]} />
          <ChoiceSelect<Show> label={t('admin.locations.col.status')} value={show} onChange={setShow} options={[
            { value: 'active', label: t('admin.locations.active') }, { value: 'inactive', label: t('admin.locations.inactive') },
            { value: 'all', label: t('admin.locations.all') },
          ]} />
        </>} />

      <FormDialog open={adding} onOpenChange={setAdding} title={t('admin.parties.add')} note={t('admin.parties.add.hint')}
        schema={newPartySchema} defaultValues={{ name: '', kinds: [], gstin: '', pan: '', stateCode: '', composition: false, overseas: false, country: '', currency: '', phone: '', email: '',
          addressLine1: '', addressLine2: '', city: '', pincode: '',
          shipAddressLine1: '', shipAddressLine2: '', shipCity: '', shipPincode: '', shipStateCode: '' }} messages={PARTY_MESSAGES} cancel={t('admin.cancel')}
        action={t('admin.parties.save')} onSubmit={async (v) => {
          const { id } = await add.submit(v);
          setAdding(false);
          later(t('admin.parties.added', { name: v.name }));
          router.push(`/admin/parties/${id}`);
          headingWhenShown(v.name.trim());
        }}>
        <PartyFields phoneTaken={{}} />
      </FormDialog>
    </>
  );
}
