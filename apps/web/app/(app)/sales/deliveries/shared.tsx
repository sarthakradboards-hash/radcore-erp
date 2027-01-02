'use client';
// What the deliveries and delivery returns screens share (RAD-125): their row types read off lib-sales' contracts, a place
// by its name, and the lines of a draft or posted document as a table. A delivery's lines name the batches and serials the
// goods came from; what posting wrote (the cost it went out at, what it sold for, the GST) is empty on a draft.
import { formatMoney, isMasked, type Masked } from '@radcore/lib-common';
import type { getDelivery, getDeliveryReturn, listDeliveries, listDeliveryReturns } from '@radcore/lib-sales/contract';
import { listLocationKinds, listLocations } from '@radcore/lib-stock/contract';
import { useEffect, useRef } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import type { z } from 'zod';
import { SelectField } from '../../../../components/ui/form/fields.tsx';
import { Pii } from '../../../../components/ui/masked.tsx';
import { Table } from '../../../../components/ui/table/table.tsx';
import { useApiList, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { asQuantity } from '../../admin/decimal.ts';
import { SALES_MESSAGES } from '../shared.tsx';
import { ReadFailed } from '../../purchases/shared.tsx';

export const STATUSES = ['draft', 'posted', 'cancelled'] as const;
export type DeliveryRow = z.output<typeof listDeliveries.output>['items'][number];
type Delivery = z.output<typeof getDelivery.output>;
export type ReturnRow = z.output<typeof listDeliveryReturns.output>['items'][number];
/** What the table reads of a line: a delivery's and a return's lines share it (they differ only in the line they point to). */
type Line = Pick<Delivery['lines'][number], 'id' | 'name' | 'sku' | 'qty' | 'batches' | 'serials' | 'taxable' | 'gst' | 'value'> &
  { conditions?: Return['lines'][number]['conditions'] };
type Return = z.output<typeof getDeliveryReturn.output>;

/** A place's name, from the location list (locations:read); a person who can't read it sees a plain word.
 * shortcut: only the first 200 places are searched, so a company with more shows "A place" for the rest; give the locations
 * contract a get-by-id when one has that many (auditor-3 on #288). */
function usePlaceName(id: string): string {
  const places = useApiList(listLocations, { filter: {} }, { limit: 200 });
  if (places.error !== null) return t('sales.delivery.place.unknown');
  return places.items.find((l) => l.id === id)?.name ?? (places.isPending ? t('loading') : t('sales.delivery.place.unknown'));
}
export const PlaceName = ({ id }: { id: string }) => usePlaceName(id);

/** The places goods can be delivered from: active places of a kind that sells. A person who can't read the kinds (or the
 * places) is offered what they can, and the server refuses a place that isn't one. `also`: one more kind to offer, for a screen that looks at units where they
 * sit (a test ride's demo units are in a demo place, which never sells). */
export function usePlaces(current: string, also?: string, only?: string) {
  const kinds = useApiQuery(listLocationKinds, {});
  const places = useApiList(listLocations, { filter: { status: 'active' } }, { limit: 200 });
  const sells = new Set(kinds.data?.kinds.filter((k) => k.sellable).map((k) => k.kind));
  const options = places.items.filter((l) => (only === undefined ? kinds.data === undefined || sells.has(l.kind) || l.kind === also : l.kind === only)).map((l) => ({ value: l.id, label: l.name }));
  // A draft's place is offered even if it can't be listed now (switched off, or hidden from this person), so it isn't lost.
  if (only === undefined && current !== '' && !options.some((o) => o.value === current)) options.push({ value: current, label: t('sales.delivery.place.unknown') });
  // A failed read is not "no places": the caller must not clear a saved one on it.
  const failed = places.error !== null && places.items.length === 0;
  // `settled`: the first read has ended. A form waits on this, not `ready`: after a failed read, a second reader of the same
  // list reads again, `ready` drops, and a form that unmounted on it would mount that reader again for ever.
  const settled = (!places.isPending || places.isFetchedAfterMount) && (!kinds.isPending || kinds.isFetchedAfterMount);
  return { options, ready: !places.isPending && !kinds.isPending, settled, failed, retry: places.refetch };
}

/** The place to fill in: the usual one if it is on offer, else the only one there is. */
export const offeredPlace = (options: readonly { value: string }[], usual: string | undefined) =>
  (options.some((o) => o.value === usual) ? usual : options.length === 1 ? options[0]!.value : undefined);
type Filled = { held: boolean; value: string } | null;
/** The form filled the box for a held vehicle, which isn't coming back any more, and nobody changed it since. */
export const stale = (filled: Filled, held: boolean, now: string) => filled !== null && filled.held && !held && now === filled.value;

/** Where returned goods go. With a serialised unit ticked, only rejects places: a returned vehicle is held there until it
 * is re-inspected (D-036), and a place chosen before that is cleared. */
export function ReturnPlaceField({ current, usual, label, placeholder }: {
  current: string; /** Chosen at first, if it is on offer. */ usual?: string | undefined; label: string; placeholder: string;
}) {
  const { control, getValues, resetField, setValue } = useFormContext<{ locationId: string; lines: { serials: string[]; serialised?: boolean | undefined }[] }>();
  const lines = useWatch({ control, name: 'lines' });
  // Vehicles only: held from the start. Beside other goods an unticked vehicle doesn't come along, so it holds nothing.
  const held = lines.some((l) => l.serials.length > 0) || (lines.length > 0 && lines.every((l) => l.serialised === true));
  // Rejects are offered for anything, so a damaged one needn't go back where it sells.
  const any = usePlaces(current, 'rejected');
  const rejects = usePlaces('', undefined, 'rejected');
  // Once for each list of places, so a place the person then clears stays cleared.
  const offered = useRef<boolean | null>(null);
  const filled = useRef<Filled>(null);
  useEffect(() => {
    const from = held ? rejects : any;
    const now = getValues('locationId');
    // A rejects place filled in for a vehicle since unticked goes with it, so good stock isn't sent there unasked.
    if (stale(filled.current, held, now)) {
      filled.current = null;
      offered.current = null;
      resetField('locationId', { defaultValue: '' });
    } else if (held && rejects.ready && !rejects.failed && now !== '' && !rejects.options.some((o) => o.value === now)) {
      setValue('locationId', '', { shouldDirty: true });
    }
    const first = offeredPlace(from.options, usual);
    if (offered.current !== held && getValues('locationId') === '' && from.ready && !from.failed && first !== undefined) {
      offered.current = held;
      filled.current = { held, value: first };
      // As the form's own starting value, so a place nobody chose doesn't count as typed on leaving.
      resetField('locationId', { defaultValue: first });
    }
  });
  const failed = held && rejects.failed;
  const hint = !held || failed ? undefined : t(rejects.ready && rejects.options.length === 0 ? 'sales.return.place.none' : 'sales.return.place.held');
  // Also while it is read again: an option that leaves the list, even for a moment, leaves the box's choice with it.
  const unread = held && (!rejects.ready || rejects.failed);
  const saved = unread && current !== '' ? [{ value: current, label: t('sales.delivery.place.unknown') }] : [];
  return (
    <>
      <SelectField name="locationId" label={label} placeholder={placeholder} options={unread ? saved : held ? rejects.options : any.options} hint={hint} />
      {failed ? <ReadFailed message={t('sales.return.place.failed')} retry={rejects.retry} /> : null}
    </>
  );
}

/** A money figure from posting: empty on a draft, a mask when the person may not see a cost. */
function Money({ x }: { x: string | null | Masked }) {
  if (x === null) return '';
  return isMasked(x) ? <Pii value={x} /> : formatMoney(x);
}

const batchesText = (l: Line) => (l.batches.some((b) => b.batchId === null)
  ? t('sales.delivery.batchUnknown') : t(l.batches.length === 1 ? 'sales.delivery.batches.one' : 'sales.delivery.batches', { n: String(l.batches.length) }));

/** The lines: item, quantity, where from, serials, and what posting wrote. */
export function DocumentLines({ caption, lines }: { caption: string; lines: readonly Line[] }) {
  return (
    <Table caption={caption} rows={lines} rowKey={(l) => l.id} stack columns={[
      { header: t('sales.line.item'), cell: (l) => <>{l.name} ({l.sku})</> },
      { header: t('sales.line.qty'), numeric: true, cell: (l) => asQuantity(l.qty) },
      { header: t('sales.delivery.col.batches'), cell: (l) => batchesText(l) },
      { header: t('sales.delivery.col.serials'), cell: (l) => l.serials.length === 0 ? t('sales.delivery.noSerials') : l.conditions?.length
        ? l.conditions.map((c) => `${c.serialNo}: ${t(`stock.adjustment.condition.${c.condition}`)}`).join(', ')
        : l.serials.join(', ') },
      { header: t('sales.delivery.col.taxable'), numeric: true, cell: (l) => <Money x={l.taxable} /> },
      { header: t('sales.delivery.col.gst'), numeric: true, cell: (l) => <Money x={l.gst} /> },
      { header: t('sales.delivery.col.value'), numeric: true, cell: (l) => <Money x={l.value} /> },
    ]} />
  );
}

/** The date refusal means something different on each document and on a cancellation, so each says its own (see the invoice's). */
const own = (code: string): Partial<Record<string, string>> => ({ ...SALES_MESSAGES, date_before_source: code });
// A delivery's own words for the two refusals that read as an invoice's in the shared ones (e2e-2 on #293).
export const DELIVERY_MESSAGES = { ...own(t('sales.delivery.err.date_before_source')), over_quantity: t('sales.delivery.err.over_quantity'),
  not_on_source: t('sales.delivery.err.not_on_source') };
export const COURIER_MESSAGES = own(t('sales.courier.err.date_before_source'));
export const DELIVERY_CANCEL_MESSAGES = { ...own(t('sales.delivery.err.cancel_date')), serial_swapped: t('sales.delivery.err.serial_swapped') };
// A return's own words for the two refusals that read as an invoice's in the shared ones (e2e-2 on #293).
// A return is refused for its delivery's date or a later cancellation's: the server's sentence names which, and the day.
const RETURN_SALES = Object.fromEntries(Object.entries(SALES_MESSAGES).filter(([code]) => code !== 'date_before_source'));
export const RETURN_MESSAGES = { ...RETURN_SALES, not_a_rejects_place: t('sales.return.place.held'), over_quantity: t('sales.return.err.over_quantity'),
  not_on_source: t('sales.return.err.not_on_source') };
export const RETURN_CANCEL_MESSAGES = { ...own(t('sales.return.err.cancel_date')), booking_live: t('sales.return.err.booking_live') };
