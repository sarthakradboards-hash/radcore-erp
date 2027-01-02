'use client';
// What a delivery line takes from the place (RAD-125 on #280's getOnHand): the batches the goods come from and, for a
// serialised item, the units. The read is a convenience, never the guard: posting checks every batch and unit again, so
// a stale list can only be refused, never trusted. A serialised line holds units of one condition only (the architect on
// RAD-112), so once a unit is picked the units of another condition can't be: the screen says why, and offers a second line
// for them. The server's own refusal (`mixed_condition`) is worded too, for a line written some other way.
import { dec, quantityString, UNIT_CONDITIONS, type Issue } from '@radcore/lib-common';
import { getOnHand } from '@radcore/lib-stock/contract';
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useController, useFormContext, useWatch } from 'react-hook-form';
import { TextField } from '../../../../components/ui/form/fields.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { asQuantity } from '../../admin/decimal.ts';
import { useBoxError } from '../../../../components/ui/form/form.tsx';
import { startTicked, countByBatch, fillPick, pickAfter, takeFrom, unlistedKeys } from './delivery-values.ts';
import { StockElsewhere } from './stock-elsewhere.tsx';

type Condition = (typeof UNIT_CONDITIONS)[number];

const isQty = (s: string) => quantityString().safeParse(s).success;

/** What the picker reads and writes of its form: the place, and each line's quantity, batch boxes and serials. A delivery's form and
 * the counter's quick bill both hold these by these names. */
type PickForm = { locationId: string; lines: { itemId?: string; qty: string; pick: Record<string, string>; serials: string[] }[] };

/** A posting's refusal names a line's `units` (the stock engine's word); the forms, and this picker, hold them as `serials`. */
export const unitsAsSerials = (issues: readonly Issue[]): Issue[] =>
  issues.map((i) => ({ ...i, path: i.path.map((p) => (p === 'units' ? 'serials' : p)) }));

/** The key a batch's quantity box has in the form: the batch's id, or "unknown" for goods whose batch isn't known. */
export const batchKey = (batchId: string | null) => batchId ?? 'unknown';

function Units({ index, units, complete, tickedRef }: {
  index: number;
  /** Set once the booked units have been ticked, so a unit the person unticks stays unticked. */
  tickedRef: RefObject<boolean>;
  units: readonly { serialNo: string; chassisNo: string | null; condition: Condition; heldForThis: boolean; batchId: string | null }[];
  /** The whole list is shown (no search, no further page), so a picked unit missing from it isn't on hand here now. */
  complete: boolean;
}) {
  const { setValue, getValues } = useFormContext<PickForm>();
  const { field } = useController<PickForm, `lines.${number}.serials`>({ name: `lines.${index}.serials` });
  const picked: readonly string[] = field.value;
  const { invalid, error } = useBoxError(`lines.${index}.serials`);
  // A picked unit's condition and batch, kept while the list is narrowed by a search and it scrolls out of view.
  const [known] = useState(() => new Map<string, { condition: Condition; batchId: string | null }>());
  for (const u of units) known.set(u.serialNo, { condition: u.condition, batchId: u.batchId });
  const first = picked.map((s) => known.get(s)?.condition).find((c) => c !== undefined);
  // The units booked for this order line start ticked (D-020), as many as the line's quantity and none another line has.
  useEffect(() => {
    // Units already on the line (a saved draft's, or the person's own) are the choice: what they untick stays unticked.
    if (picked.length > 0) tickedRef.current = true;
    if (tickedRef.current) return;
    const taken = new Set(getValues('lines').flatMap((l) => l.serials));
    const want = getValues(`lines.${index}.qty`).trim();
    const held = startTicked(units, taken, isQty(want) ? Number(want) : 0);
    if (held.length === 0) return;
    tickedRef.current = true;
    field.onChange(held.map((u) => u.serialNo));
    setValue(`lines.${index}.pick`, pickAfter(getValues(`lines.${index}.pick`), countByBatch(held.map((u) => u.batchId))));
  }, [units]);
  const toggle = (serialNo: string) => {
    const next = picked.includes(serialNo) ? picked.filter((s) => s !== serialNo) : [...picked, serialNo];
    field.onChange(next);
    const setPick = (counts: Record<string, string>) => setValue(`lines.${index}.pick`, pickAfter(getValues(`lines.${index}.pick`), counts));
    if (next.length === 0) { setPick({}); return; }
    setValue(`lines.${index}.qty`, String(next.length));
    // Each unit is taken from its own batch, so the batch boxes follow what is ticked. shortcut: only when every ticked unit's
    // batch is known (one saved in a draft and not listed now leaves the boxes as they are), when a draft's own units are listed too.
    const batchOf = next.map((s) => known.get(s));
    if (batchOf.every((k) => k !== undefined)) {
      setPick(countByBatch(batchOf.map((k) => k.batchId)));
    }
  };
  return (
    <>
      <p>{t('sales.delivery.form.serials.picked', { n: String(picked.length) })}</p>
      <ul className="admin-checklist">
        {complete ? picked.filter((s) => !units.some((u) => u.serialNo === s)).map((serialNo) => (
          <li key={serialNo}>
            <label className="admin-grant">
              <input type="checkbox" {...invalid} checked onChange={() => toggle(serialNo)} />
              <span>{serialNo}, {t('sales.delivery.form.notOnHand')}</span>
            </label>
          </li>
        )) : null}
        {units.map((u) => {
          const other = first !== undefined && u.condition !== first && !picked.includes(u.serialNo);
          const label = [u.serialNo, u.chassisNo, t(`sales.delivery.form.condition.${u.condition}`),
            u.heldForThis ? t('sales.delivery.form.serials.held') : null, other ? t('sales.delivery.form.serials.otherCondition') : null]
            .filter((x): x is string => x !== null).join(', ');
          return (
            <li key={u.serialNo}>
              <label className="admin-grant">
                <input type="checkbox" {...(other ? {} : invalid)} checked={picked.includes(u.serialNo)} disabled={other} onChange={() => toggle(u.serialNo)} />
                <span>{label}</span>
              </label>
            </li>
          );
        })}
      </ul>
      {error}
    </>
  );
}

/** Another place leaves none of the old one's batch numbers, which `fill` would take as typed, nor its ticked serials. A layout
 * effect: before StockPick's own. */
export function usePlaceReset(index: number, locationId: string) {
  const { setValue, getValues } = useFormContext<PickForm>();
  const place = useRef(locationId);
  useLayoutEffect(() => {
    if (place.current === locationId) return;
    place.current = locationId;
    setValue(`lines.${index}.pick`, pickAfter(getValues(`lines.${index}.pick`), {}));
    setValue(`lines.${index}.serials`, []);
  }, [locationId, index, setValue, getValues]);
}

/** One line's stock: the position, a quantity box for each batch with stock here, and the units of a serialised item. */
/** `forDocument` names the document line the units are promised to (an order line), so they show as held for it; a counter bill has none.
 * `fill` writes the batch quantities in from the line's quantity (never for serialised items, whose units the person picks). */
export function StockPick({ index, itemId, forDocument, fill = false, onSplit }: {
  index: number; itemId: string; forDocument?: string; fill?: boolean; onSplit: () => void;
}) {
  const { control, getValues, setValue } = useFormContext<PickForm>();
  const lines = useWatch({ control, name: 'lines' });
  const want = lines[index]?.qty ?? '';
  const locationId = useWatch({ control, name: 'locationId' });
  const picks = useWatch({ control, name: `lines.${index}.pick` });
  const [q, setQ] = useState('');
  const tickedRef = useRef(false);
  const ready = locationId !== '' && itemId !== '';
  const stock = useApiQuery(getOnHand, {
    itemId, locationId, ...(forDocument === undefined ? {} : { forDocument }), ...(q.trim() === '' ? {} : { q: q.trim() }), limit: 200,
  }, { enabled: ready });
  // What this line may draw on: what is here, less what the lines above take of the same item.
  const free = (stock.data?.batches ?? []).map((b) => {
    const key = batchKey(b.batchId);
    const above = lines.slice(0, index).filter((l) => (l.itemId ?? '') === itemId).map((l) => l.pick[key]?.trim() ?? '');
    return { key, qty: above.reduce((q, n) => (isQty(n) ? q.minus(n) : q), dec(b.qty)).toString() };
  });
  const fills = fill && stock.data !== undefined && stock.data.units === null;
  const basis = fills ? JSON.stringify([itemId, locationId, want, free]) : '';
  const filled = useRef<{ at: string; boxes: Record<string, string> }>({ at: '', boxes: {} });
  useEffect(() => {
    if (basis === '') return;
    const at = `${itemId} ${locationId}`;
    let current = getValues(`lines.${index}.pick`);
    let ours = filled.current.boxes;
    if (filled.current.at === '') {
      // A draft's saved numbers that are what filling would write are still ours, so a new quantity redoes them.
      const would = takeFrom(free, want);
      if (Object.keys({ ...would, ...current }).every((k) => (current[k] ?? '') === (would[k] ?? ''))) ours = would;
    } else if (filled.current.at !== at) {
      // Another item or place: what was written was for that one.
      current = Object.fromEntries(Object.keys(current).map((k) => [k, '']));
      ours = {};
    }
    const { pick, filled: boxes } = fillPick(free, want, current, ours);
    filled.current = { at, boxes };
    setValue(`lines.${index}.pick`, pick);
    // `basis` is everything the fill is worked out from, so typing in a batch box doesn't run it.
  }, [basis]);
  if (locationId === '') return <p>{t('sales.delivery.form.onHand.place')}</p>;
  if (stock.error !== null) {
    // The read failed: the batches can still be written by hand, one box for goods of no known batch and one for each already held.
    const keys = Object.keys(picks).includes('unknown') ? Object.keys(picks) : ['unknown', ...Object.keys(picks)];
    return (
      <>
        <p role="alert" className="kit-form-alert">{t('sales.delivery.form.onHand.error')}</p>
        <fieldset>
          <legend>{t('sales.delivery.form.batches')}</legend>
          {keys.map((key) => (
            <TextField key={key} name={`lines.${index}.pick.${key}`} inputMode="decimal" autoComplete="off"
              label={key === 'unknown' ? t('sales.delivery.form.batch.byHand.unknown') : t('sales.delivery.form.batch.byHand', { n: String(keys.filter((k) => k !== 'unknown').indexOf(key) + 1) })} />
          ))}
        </fieldset>
      </>
    );
  }
  if (stock.data === undefined) return <p>{t('sales.delivery.form.onHand.loading')}</p>;
  const { position, batches, units } = stock.data;
  const listed = batches.map((b) => batchKey(b.batchId));
  const unlisted = unlistedKeys(picks, listed);
  // With no batch listed (a service line is not stocked; or nothing on hand) goods of no known batch can still be named, else the line can't be saved.
  // Not where a stocked item simply has none and the server won't let it go below zero.
  const needsUnknown = batches.length === 0 && (!stock.data.stocked || stock.data.mayGoNegative) && !unlisted.includes('unknown');
  const none = stock.data.stocked && dec(position).lte(0);
  const available = free.reduce((q, b) => (dec(b.qty).gt(0) ? q.plus(b.qty) : q), dec('0'));
  const short = fills && stock.data.stocked && !none && isQty(want.trim()) && available.lt(want.trim()) ? dec(want.trim()).minus(available) : null;
  return (
    <>
      {none ? <StockElsewhere itemId={itemId} locationId={locationId} place={stock.data.locationName} />
        : <p>{t('sales.delivery.form.onHand', { n: asQuantity(position) })}</p>}
      {short === null ? null : <p role="status" className="auth-notice">{t('sales.delivery.form.short', { n: asQuantity(short.toString()) })}</p>}
      {/* Held for another order, or not fit to sell: on hand, but not in the list below (D-064). */}
      {units === null || units.next !== null || q.trim() !== '' || dec(position).lte(units.items.length) ? null
        : <p className="kit-field-hint">{t('sales.delivery.form.serials.unpickable', { n: asQuantity(dec(position).minus(units.items.length).toString()) })}</p>}
      {/* A serialised item's batch numbers follow the units ticked, so they aren't asked for (D-063). */}
      {(units !== null && unlisted.length === 0) || (batches.length === 0 && !needsUnknown && unlisted.length === 0) ? null : <fieldset>
        <legend>{t('sales.delivery.form.batches')}</legend>
        <p className="kit-field-hint">{t('sales.delivery.form.batches.hint')}</p>
        {batches.map((b) => {
          const name = b.batchNo === null ? t('sales.delivery.form.batch.unknown')
            : b.supplierName === null ? t('sales.delivery.form.batch.no', { no: b.batchNo })
              : t('sales.delivery.form.batch.supplier', { no: b.batchNo, supplier: b.supplierName });
          return (
            <TextField key={batchKey(b.batchId)} name={`lines.${index}.pick.${batchKey(b.batchId)}`} inputMode="decimal" autoComplete="off"
              label={t('sales.delivery.form.batch', { batch: name, n: asQuantity(b.qty) })} />
          );
        })}
        {needsUnknown ? (<TextField name={`lines.${index}.pick.unknown`} inputMode="decimal" autoComplete="off"
          label={t('sales.delivery.form.batch.byHand.unknown')} />) : null}
        {unlisted.map((key) => (
          <TextField key={key} name={`lines.${index}.pick.${key}`} inputMode="decimal" autoComplete="off"
            label={t('sales.delivery.form.batch', { batch: t('sales.delivery.form.batch.gone'), n: '0' })} />
        ))}
      </fieldset>}
      {units === null ? null : (
        <fieldset>
          <legend>{t('sales.delivery.form.serials')}</legend>
          <p className="kit-field-hint">{t('sales.delivery.form.serials.hint')}</p>
          <div className="kit-field">
            <label htmlFor={`serial-search-${String(index)}`}>{t('sales.delivery.form.serials.search')}</label>
            <input id={`serial-search-${String(index)}`} type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
          </div>
          {units.items.length === 0 ? <p>{t('sales.delivery.form.serials.none')}</p> : <Units index={index} units={units.items} complete={q.trim() === '' && units.next === null} tickedRef={tickedRef} />}
          <button type="button" className="kit-button" onClick={onSplit}>{t('sales.delivery.form.serials.split')}</button>
        </fieldset>
      )}
    </>
  );
}
