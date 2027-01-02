'use client';
// What a party or item box ends with (RAD-221): Create "…", Create and edit… and Search more…. What is created is saved
// into Masters through Masters' own contracts and forms, and only someone holding the Masters write key is offered it.
import { createParty, getCompany, findParties } from '@radcore/lib-accounts/contract';
import { createItem, listItemCategories, listItems, listUnitsOfMeasure } from '@radcore/lib-stock/contract';
import { useState, type ReactNode } from 'react';
import { z } from 'zod';
import { useMe } from '../../components/shell/session-provider.tsx';
import { Dialog } from '../../components/ui/dialog/dialog.tsx';
import { FormDialog } from '../../components/ui/dialog/form-dialog.tsx';
import { SearchBox } from '../../components/ui/form/search-box.tsx';
import { later } from '../../components/ui/live-region.tsx';
import { stateName } from '@radcore/lib-common';
import { useApiList, useApiMutation, useApiQuery, useApiSearch } from '../../lib/api/query.ts';
import { t } from '../../lib/i18n/index.ts';
import { costField } from './admin/items/cost-field.ts';
import { ItemFields, newItemSchema } from './admin/items/item-fields.tsx';
import { newPartySchema, PARTY_MESSAGES, PartyFields } from './admin/parties/party-fields.tsx';
import { MESSAGES } from './admin/shared.tsx';

type Found = { id: string; name: string };
type Choose = (record: Found) => void;
/** A hook: the box's extra options for what is typed, and the dialog they open. */
export type Masters = (label: string, query: string, choose: Choose) => {
  actions: { key: string; label: string; onSelect: () => void }[];
  dialog: ReactNode;
};

type Open = { kind: 'confirm' | 'edit' | 'more'; name: string } | null;
const nothing = z.object({});

/** Typed text that is a whole phone number, not a name. */
const isPhone = (text: string) => /^\+?[\d\s()-]+$/.test(text) && text.replaceAll(/\D/g, '').length >= 10 && text.length <= 20;
/** A number searches by phone only for someone who sees phones (parties:contact), matched exactly (RAD-103). */
const searchFilter = (text: string, mayPhone: boolean) => (mayPhone && isPhone(text) ? { phone: text } : { search: text });

/** A number too long to be a name, a whole phone or one mistyped: no letter and six digits or more. */
const isNumber = (text: string) => !/\p{L}/u.test(text) && text.replaceAll(/\D/g, '').length >= 6;

function actionsFor(query: string, mayCreate: boolean, open: (o: Open) => void, quick?: (name: string) => void) {
  return [
    ...(mayCreate ? [
      ...(quick === undefined ? [] : [{ key: 'create', label: t('kit.picker.create', { name: query }), onSelect: () => quick(query) }]),
      { key: 'edit', label: t('kit.picker.createEdit'), onSelect: () => open({ kind: 'edit', name: query }) },
    ] : []),
    { key: 'more', label: t('kit.picker.more'), onSelect: () => open({ kind: 'more', name: query }) },
  ];
}

type List = { items: readonly Found[]; isPending: boolean; error: Error | null; refetch: () => void; hasNextPage: boolean;
  fetchNextPage: () => void };

/** "Search more…": every match, a page at a time. */
function More({ title, search, onSearch, list, choose, close }: {
  title: string; search: string; onSearch: (s: string) => void; list: List; choose: Choose; close: () => void;
}) {
  return (
    <Dialog open onOpenChange={close} title={title}>
      <SearchBox label={title} action={t('kit.picker.more.apply')} onSearch={onSearch} />
      {list.error !== null ? (
        <div role="alert" className="kit-form-alert">
          {t('kit.picker.error')} <button type="button" className="kit-button" onClick={list.refetch}>{t('error.retry')}</button>
        </div>
      ) : list.isPending ? <p>{t('loading')}</p> : list.items.length === 0 ? <p>{t('kit.picker.none', { query: search })}</p> : (
        <ul>
          {list.items.map((r) => (
            <li key={r.id}><button type="button" className="kit-button" onClick={() => { choose(r); close(); }}>{r.name}</button></li>
          ))}
        </ul>
      )}
      {list.hasNextPage ? <button type="button" className="kit-button" onClick={list.fetchNextPage}>{t('kit.table.more')}</button> : null}
    </Dialog>
  );
}

function MoreParties({ kind, initial, ...rest }: { kind: PartyKind; initial: string; title: string; choose: Choose; close: () => void }) {
  const [search, setSearch] = useState(initial);
  const may = useMe().permissions.includes('parties:contact');
  const list = useApiList(findParties, { filter: { ...partyFilter(kind), ...(search === '' ? {} : searchFilter(search.trim(), may)) } });
  return <More {...rest} search={search} onSearch={setSearch} list={list} />;
}

function MoreItems({ initial, ...rest }: { initial: string; title: string; choose: Choose; close: () => void }) {
  const [search, setSearch] = useState(initial);
  const list = useApiList(listItems, { filter: { active: true, ...(search === '' ? {} : { search }) } });
  return <More {...rest} search={search} onSearch={setSearch} list={list} />;
}

type PartyKind = 'customer' | 'supplier';
const partyFilter = (kind: PartyKind) =>
  ({ ...(kind === 'customer' ? { sellsTo: true as const } : { buysFrom: true as const }), active: true as const });

const blankParty = { gstin: '', pan: '', stateCode: '', composition: false, overseas: false, country: '', currency: '', phone: '', email: '',
  addressLine1: '', addressLine2: '', city: '', pincode: '' };

/** A sales form's customer box: by name or GSTIN, or, for someone who sees phones (parties:contact), by a full phone number.
 * The number is matched exactly, never in part (RAD-103). */
export function useCustomerSearch(query: string) {
  const may = useMe().permissions.includes('parties:contact');
  return useApiSearch(findParties, query, { params: { filter: partyFilter('customer') },
    filterFor: (text) => searchFilter(text, may) });
}

function partyMasters(kind: PartyKind): Masters {
  return function usePartyMasters(label, query, choose) {
    const { permissions } = useMe();
    const may = permissions.includes('parties:write');
    const [open, setOpen] = useState<Open>(null);
    const add = useApiMutation(createParty, { invalidates: [findParties] });
    // A party needs a state. A customer named alone takes the company's own, as a walk-in's does. A supplier's decides
    // the GST on its bills, so it is asked for; so is a customer's from someone who can't read the company profile.
    const company = useApiQuery(getCompany, {}, { enabled: kind === 'customer' && may && permissions.includes('company:read') });
    const state = kind === 'customer' ? company.data?.company?.stateCode : undefined;
    const added = (id: string, name: string) => { choose({ id, name }); later(t('admin.parties.added', { name })); };
    // Create "…" shows what it will make before making it: one arrow and Enter too many added a customer.
    const quick = (name: string) => setOpen({ kind: state === undefined ? 'edit' : 'confirm', name });
    const make = async (name: string, stateCode: string) => {
      const { id } = await add.submit({ name, kinds: [kind], gstin: null, pan: null, composition: false, stateCode, phone: null, email: null,
        addressLine1: null, addressLine2: null, city: null, pincode: null });
      close();
      added(id, name);
    };
    const close = () => setOpen(null);
    return {
      // A number is never made a name in one press: "Create and edit…" puts it in the Phone box.
      actions: actionsFor(query, may, setOpen, isNumber(query) ? undefined : quick),
      dialog: open === null ? null : open.kind === 'more' ? (
        <MoreParties kind={kind} initial={open.name} title={t('kit.picker.more.title', { what: label })} choose={choose} close={close} />
      ) : open.kind === 'confirm' && state !== undefined ? (
        <FormDialog onOpenChange={close} title={t('kit.picker.confirm.title', { name: open.name })} description={t('kit.picker.confirm.body', { state: stateName(state) ?? state })}
          schema={nothing} defaultValues={{}} messages={PARTY_MESSAGES} cancel={t('admin.cancel')} action={t('kit.picker.confirm.add')} onSubmit={() => make(open.name, state)} />
      ) : (
        <FormDialog onOpenChange={close} title={t('admin.parties.add')} schema={newPartySchema}
          defaultValues={{ ...blankParty, ...(isNumber(open.name) ? { name: '', phone: open.name.trim() } : { name: open.name }), kinds: [kind] }} messages={PARTY_MESSAGES} cancel={t('admin.cancel')}
          action={t('admin.parties.save')} onSubmit={async (v) => { const { id } = await add.submit(v); close(); added(id, v.name); }}>
          <PartyFields phoneTaken={{ filter: partyFilter(kind), onUse: (p) => { close(); choose(p); } }} />
        </FormDialog>
      ),
    };
  };
}

export const customerMasters = partyMasters('customer');
export const supplierMasters = partyMasters('supplier');

function NewItem({ name, close, added }: { name: string; close: () => void; added: (id: string, name: string) => void }) {
  const cost = costField(useMe().permissions.includes('cost:read'), undefined);
  const categoryList = useApiQuery(listItemCategories, {});
  const unitList = useApiQuery(listUnitsOfMeasure, {});
  const categories = categoryList.data?.categories ?? [];
  const units = unitList.data?.units ?? [];
  const retry = () => { void categoryList.refetch(); void unitList.refetch(); };
  const add = useApiMutation(createItem, { invalidates: [listItems] });
  return (
    <FormDialog onOpenChange={close} title={t('admin.items.add')} schema={newItemSchema}
      defaultValues={{ sku: '', name, categoryId: '', hsn: '', unit: '', barcode: '', weightKg: '', minQty: '', serialised: false, hasChassis: false, ...cost.defaults }}
      messages={MESSAGES} cancel={t('admin.cancel')} action={t('admin.items.add')}
      onSubmit={async (v) => { const { id } = await add.submit(v); close(); later(t('admin.items.added', { sku: v.sku })); added(id, v.name); }}>
      {categoryList.error === null && unitList.error === null ? null : (
        <div role="alert" className="kit-form-alert">
          {t('kit.picker.lists.error')} <button type="button" className="kit-button" onClick={retry}>{t('error.retry')}</button>
        </div>
      )}
      <ItemFields categories={categories} units={units} withSku cost={cost.cost} />
    </FormDialog>
  );
}

/** An item needs a SKU, category, HSN and unit, so there is no one-click create: only the dialog. */
export const itemMasters: Masters = function useItemMasters(label, query, choose) {
  const may = useMe().permissions.includes('items:write');
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  return {
    actions: actionsFor(query, may, setOpen),
    dialog: open === null ? null : open.kind === 'more' ? (
      <MoreItems initial={open.name} title={t('kit.picker.more.title', { what: label })} choose={choose} close={close} />
    ) : <NewItem name={open.name} close={close} added={(id, name) => choose({ id, name })} />,
  };
};
