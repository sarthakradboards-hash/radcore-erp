'use client';
// Where an order's goods go (RAD-254): the boxes on the order form, filled from the party's shipping address (or the order's own), and the line the
// order and delivery pages show. An address this person can't see is never filled in or sent: the server keeps it, or copies the party's.
import { getParty, shipAddressText } from '@radcore/lib-accounts/contract';
import { GST_STATES, isMasked, stateName, type Masked } from '@radcore/lib-common';
import { useEffect, type RefObject } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { SelectField, TextAreaField, TextField } from '../../../components/ui/form/fields.tsx';
import { Pii } from '../../../components/ui/masked.tsx';
import { useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';

export type ShipBoxes = { name: string; address: string; stateCode: string };
export type SavedShip = { name: string | null; address: string | Masked | null; stateCode: string } | null;
const NO_SHIP: ShipBoxes = { name: '', address: '', stateCode: '' };

/** All three, or none (the billing address). */
export const shipBoxes = z.object({ name: z.string().trim().max(200), address: z.string().trim().max(400), stateCode: z.string() })
  .superRefine((s, c) => {
    const empty = (['name', 'address', 'stateCode'] as const).filter((k) => s[k] === '');
    if (empty.length < 3) for (const k of empty) c.addIssue({ code: 'custom', path: [k], message: t('sales.ship.all') });
  });

const differs = (a: ShipBoxes, b: ShipBoxes) => a.name !== b.name || a.address !== b.address || a.stateCode !== b.stateCode;

/** What to send: nothing while the boxes are as filled, so the server keeps or copies; emptied, the billing address. */
export function shipChange(now: ShipBoxes, filled: ShipBoxes): { shipTo?: ShipBoxes | null } {
  if (!differs(now, filled)) return {};
  return { shipTo: now.name === '' ? null : now };
}

/** A ship-to as boxes; empty when there's none, or part of it can't be seen. */
export const boxesOf = (s: SavedShip): ShipBoxes =>
  (s === null || s.name === null || typeof s.address !== 'string' ? NO_SHIP : { name: s.name, address: s.address, stateCode: s.stateCode });

const STATES = [{ value: '', label: t('sales.ship.billing') }, ...Object.entries(GST_STATES)
  .sort(([, a], [, b]) => a.localeCompare(b)).map(([value, label]) => ({ value, label }))];

/** The boxes. `saved` is an order's own ship-to and whose it is; for another party, that party's shipping address. */
export function ShipFields({ saved, filledRef }: { saved?: { partyId: string; shipTo: SavedShip } | undefined; filledRef: RefObject<ShipBoxes> }) {
  const { control, getValues, resetField } = useFormContext();
  const partyId = useWatch({ control, name: 'partyId' }) as string;
  const own = saved !== undefined && saved.partyId === partyId;
  const party = useApiQuery(getParty, { id: partyId }, { enabled: partyId !== '' && !own }).data;
  const from: SavedShip = own ? saved.shipTo : party === undefined || party.shipStateCode === null ? null : {
    name: party.name, stateCode: party.shipStateCode,
    address: isMasked(party.shipAddressLine1) ? party.shipAddressLine1 : shipAddressText(party),
  };
  const { name, address, stateCode } = boxesOf(from);
  // Refilled only while the boxes are as last filled: what a person typed stays, all three together, and is still sent.
  useEffect(() => {
    const next = { name, address, stateCode };
    const untouched = !differs(getValues('shipTo') as ShipBoxes, filledRef.current);
    filledRef.current = next;
    if (untouched) for (const [k, value] of Object.entries(next)) resetField(`shipTo.${k}`, { defaultValue: value });
  }, [name, address, stateCode, filledRef, getValues, resetField]);
  return (
    <fieldset>
      <legend>{t('sales.ship.legend')}</legend>
      <p>{t(from !== null && isMasked(from.address) ? 'sales.ship.hidden' : 'sales.ship.hint')}</p>
      <TextField name="shipTo.name" label={t('sales.ship.name')} autoComplete="off" />
      <TextAreaField name="shipTo.address" label={t('sales.ship.address')} />
      <SelectField name="shipTo.stateCode" label={t('sales.ship.state')} options={STATES} />
    </fieldset>
  );
}

/** A saved ship-to as a fact of a document, when it has one. */
export function ShipFact({ shipTo }: { shipTo: SavedShip }) {
  if (shipTo === null) return null;
  return (
    <>
      <dt>{t('sales.invoice.shipTo')}</dt>
      <dd>{shipTo.name === null ? null : `${shipTo.name}, `}{shipTo.address === null || shipTo.address === '' ? null : <><Pii value={shipTo.address} />, </>}
        {stateName(shipTo.stateCode) ?? shipTo.stateCode}</dd>
    </>
  );
}
