'use client';
// A party's fields (RAD-99 on RAD-90's contracts), shared by "New party" and the party's own page, on createParty's
// schema. The changes are only about the boxes: an empty optional box is the contract's null. The rules between the
// tax fields are the contract's own partyTaxIssues, so the form shows them on the right field before sending.
// Contact fields the server masked for this person (no parties:contact) show read-only and are never sent (RAD-40).
// An overseas supplier (RAD-169 on RAD-153, ADR-010 §4) has no GSTIN, PAN or composition and is in state 96: ticking it
// clears and hides those boxes and sets the state; the contract's own rules still say what's wrong, in place.
import { GST_STATES, isMasked, stateName } from '@radcore/lib-common';
import { createParty, findParties, PARTY_KINDS, partyTaxIssues } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import { useEffect, useId, useRef } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { z } from 'zod';
import {
  CheckboxField, CheckboxesField, MaskedField, SelectField, TextField,
} from '../../../../components/ui/form/fields.tsx';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { MESSAGES } from '../shared.tsx';
import { OTHER_COUNTRY, overseasChange, type TaxBoxes } from './overseas.ts';

const shape = createParty.input.shape;
/** A box the person may leave empty: empty is the contract's null. */
const optional = <S extends z.ZodType<unknown, string | null>>(schema: S) => z.string().trim().transform((s) => (s === '' ? null : s)).pipe(schema);
const fields = {
  ...shape,
  gstin: optional(shape.gstin), pan: optional(shape.pan), phone: optional(shape.phone), email: optional(shape.email),
  addressLine1: optional(shape.addressLine1), addressLine2: optional(shape.addressLine2), city: optional(shape.city),
  pincode: optional(shape.pincode),
  country: optional(shape.country.unwrap()), currency: optional(shape.currency.unwrap()),
  shipAddressLine1: optional(shape.shipAddressLine1.unwrap()), shipAddressLine2: optional(shape.shipAddressLine2.unwrap()), shipCity: optional(shape.shipCity.unwrap()),
  shipPincode: optional(shape.shipPincode.unwrap()), shipStateCode: optional(shape.shipStateCode.unwrap()),
};
export const newPartySchema = z.object(fields).superRefine((p, c) => {
  for (const i of partyTaxIssues(p)) c.addIssue({ code: 'custom', path: i.path, message: i.message });
});
// An edit sends what changed; the server checks the tax rules on the party as it will be.
export const editPartySchema = z.object(fields).partial();

/** A party's state in words; 96, other country, is an overseas supplier's. */
export const partyStateName = (code: string) =>
  code === OTHER_COUNTRY ? t('admin.parties.state.96') : stateName(code) ?? code;
/** The admin words, but a refused party never names its tax boxes: for an overseas supplier they're hidden. */
export const PARTY_MESSAGES = { ...MESSAGES, invalid_input: t('admin.parties.err.invalid') };
const STATES = Object.entries(GST_STATES).sort(([, a], [, b]) => a.localeCompare(b))
  .map(([code, name]) => ({ value: code, label: `${name} (${code})` }));
/** A party's kinds as words: "Customer, Supplier". */
export const kindsText = (kinds: readonly (typeof PARTY_KINDS)[number][]) =>
  kinds.map((k) => t(`admin.parties.kind.${k}`)).join(', ');
const kindOptions = () => PARTY_KINDS.map((k) => ({ value: k, label: t(`admin.parties.kind.${k}`) }));

/** A contact field: masked for this person, so read-only and never sent; or a box they may fill. */
function Contact({ name, label, ...native }: { name: string; label: string } & Parameters<typeof TextField>[0]) {
  const value: unknown = useFormContext().getValues(name);
  return isMasked(value) ? <MaskedField name={name} label={label} /> : <TextField name={name} label={label} {...native} />;
}

/** The shipping state: words while the address is masked for this person, who can't change part of what they can't see. */
function ShipState() {
  const { getValues } = useFormContext();
  const code = getValues('shipStateCode') as string;
  return isMasked(getValues('shipAddressLine1'))
    ? <p>{t('admin.parties.ship.state')}: {partyStateName(code)}</p>
    : <SelectField name="shipStateCode" label={t('admin.parties.ship.state')} options={[{ value: '', label: t('admin.parties.ship.same') }, ...STATES]} />;
}

/** On a new party's form: the filter its box may choose from, and how to choose one of them instead. */
type PhoneTaken = { filter?: { sellsTo?: true; buysFrom?: true; active?: true }; onUse?: (party: { id: string; name: string }) => void };

/** Who already has the number typed (D-071). A warning, never a refusal: phones may be shared. */
function TakenPhone({ filter = {}, onUse }: PhoneTaken) {
  const phone = String(useWatch({ name: 'phone' }) ?? '').trim();
  const may = useMe().permissions.includes('parties:contact');
  const enough = may && phone.length <= 20 && phone.replaceAll(/\D/g, '').length >= 10;
  const found = useApiList(findParties, { filter: { ...filter, phone } }, { enabled: enough });
  const id = useId();
  // The region stands before anything is in it, so what arrives is read out.
  return (
    <div role="status">
      {!enough || found.items.length === 0 ? null : (
        <>
          <p>{t('admin.parties.phoneTaken')}</p>
          <ul>
            {found.items.map((p) => {
              const about = [p.name, isMasked(p.city) ? null : p.city, p.gstin].filter(Boolean).join(', ');
              return (
                <li key={p.id}>
                  {onUse === undefined ? <Link href={`/admin/parties/${p.id}`} target="_blank">{about}</Link> : (
                    <>
                      <span id={`${id}-${p.id}`}>{about}</span>{' '}
                      <button type="button" className="kit-button" aria-describedby={`${id}-${p.id}`}
                        onClick={() => onUse({ id: p.id, name: p.name })}>{t('admin.parties.phoneUse')}</button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

export function PartyFields({ phoneTaken }: { phoneTaken?: PhoneTaken }) {
  const { watch, setValue } = useFormContext();
  const kept = useRef<TaxBoxes | null>(null);
  const kinds = watch('kinds') as readonly string[] | undefined;
  const overseas = watch('overseas') === true;
  useEffect(() => {
    // Only the person's own tick acts: a saved overseas party loads as it is.
    const sub = watch((v, { name }) => {
      if (name !== 'overseas') return;
      const change = overseasChange(v['overseas'] === true,
        { gstin: v['gstin'], pan: v['pan'], composition: v['composition'], stateCode: v['stateCode'] }, kept.current);
      kept.current = change.kept;
      for (const [f, value] of Object.entries(change.set)) setValue(f, value);
      if (v['overseas'] !== true) { setValue('country', ''); setValue('currency', ''); }
    });
    return () => sub.unsubscribe();
  }, [watch, setValue]);
  return (
    <>
      <h3 className="kit-form-head">{t('admin.parties.head.who')}</h3>
      <TextField name="name" label={t('admin.parties.name')} autoComplete="off" />
      <CheckboxesField name="kinds" label={t('admin.parties.kinds')} options={kindOptions()} />
      {/* Offered for a supplier; kept while ticked, so the "supplier only" refusal shows where it can be undone. */}
      {overseas || (kinds?.includes('supplier') ?? false)
        ? <CheckboxField name="overseas" label={t('admin.parties.overseas')} hint={t('admin.parties.overseas.hint')} /> : null}
      <h3 className="kit-form-head">{t('admin.parties.head.tax')}</h3>
      {overseas ? (
        <>
          <p>{t('admin.parties.overseas.state')}</p>
          <TextField name="country" label={t('admin.parties.country')} autoComplete="off" />
          <TextField name="currency" label={t('admin.parties.currency')} hint={t('admin.parties.currency.hint')} autoComplete="off" />
        </>
      ) : (
        <>
          <TextField name="gstin" label={t('admin.parties.gstin')} hint={t('admin.parties.gstin.hint')} autoComplete="off" spellCheck={false} />
          <TextField name="pan" label={t('admin.parties.pan')} hint={t('admin.parties.pan.hint')} autoComplete="off" spellCheck={false} />
          <SelectField name="stateCode" label={t('admin.parties.state')} placeholder={t('admin.parties.state.choose')} options={STATES} />
          <CheckboxField name="composition" label={t('admin.parties.composition')} hint={t('admin.parties.composition.hint')} />
        </>
      )}
      <h3 className="kit-form-head">{t('admin.parties.head.contact')}</h3>
      <Contact name="phone" label={t('admin.parties.phone')} type="tel" autoComplete="off" />
      {phoneTaken === undefined ? null : <TakenPhone {...phoneTaken} />}
      <Contact name="email" label={t('admin.parties.email')} type="email" autoComplete="off" />
      <Contact name="addressLine1" label={t('admin.parties.address1')} autoComplete="off" />
      <Contact name="addressLine2" label={t('admin.parties.address2')} autoComplete="off" />
      <Contact name="city" label={t('admin.parties.city')} autoComplete="off" />
      <Contact name="pincode" label={t('admin.parties.pincode')} inputMode="numeric" autoComplete="off" />
      <fieldset>
        <legend>{t('admin.parties.ship')}</legend>
        <p className="kit-field-hint">{t('admin.parties.ship.hint')}</p>
        {/* First: "Same as billing" says whether the boxes under it matter. */}
        <ShipState />
        <Contact name="shipAddressLine1" label={t('admin.parties.ship.address1')} autoComplete="off" />
        <Contact name="shipAddressLine2" label={t('admin.parties.ship.address2')} autoComplete="off" />
        <Contact name="shipCity" label={t('admin.parties.ship.city')} autoComplete="off" />
        <Contact name="shipPincode" label={t('admin.parties.ship.pincode')} inputMode="numeric" autoComplete="off" />
      </fieldset>
    </>
  );
}
