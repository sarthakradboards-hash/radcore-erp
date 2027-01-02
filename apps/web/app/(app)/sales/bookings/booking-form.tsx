'use client';
// The form a booking is written in (RAD-127 on RAD-117's contract): a confirmed order and its one-vehicle line, the unit, and the
// advance. The unit is typed as a serial number; the model's free units are offered to pick from, wherever they are, a
// convenience the server checks again (unit_held, unit_unavailable). The read is the stock one (stock:read): a person
// without it can still type the serial number.
import { formatDate, indiaDate } from '@radcore/lib-common';
import { getLead, listLeads } from '@radcore/lib-crm/contract';
import { getQuote, listBookableOrders } from '@radcore/lib-sales/contract';
import { listStockUnits } from '@radcore/lib-stock/contract';
import { useEffect, useRef, useState } from 'react';
import { useFormContext, useFormState, useWatch } from 'react-hook-form';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { SelectField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { useApiList, useApiQuery, useApiSearch } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { DocPicker } from '../picked-field.tsx';
import { useMoneyAccounts } from '../money-accounts.ts';
import { bookingSchema, type BookingInput, type BookingValues } from './booking-values.ts';
import { BOOKING_MESSAGES } from './shared.ts';

/** The model's free units, each with its place, to fill the form's serial number from. */
export function Units({ itemId }: { itemId: string }) {
  const { control, getValues, setValue } = useFormContext<BookingInput>();
  const chosen = useWatch({ control, name: 'serialNo' });
  const units = useApiList(listStockUnits, { filter: { itemId, free: 'booking' } });
  // The only free one is filled in, into an empty box.
  const only = units.items.length === 1 && !units.hasNextPage ? units.items[0]!.serialNo : null;
  useEffect(() => { if (only !== null && getValues('serialNo') === '') setValue('serialNo', only); }, [only, getValues, setValue]);
  if (units.error !== null) return <p role="alert" className="kit-form-alert">{t('sales.booking.form.units.error')}</p>;
  return (
    <fieldset>
      <legend>{t('sales.booking.form.units')}</legend>
      {!units.isPending && units.items.length === 0 ? <p>{t('sales.booking.form.units.none')}</p> : null}
      <ul className="admin-checklist">
        {units.items.map((u) => (
          <li key={u.id}>
            <button type="button" className="kit-button" aria-pressed={chosen === u.serialNo} onClick={() => setValue('serialNo', u.serialNo, { shouldValidate: true, shouldDirty: true })}>
              {t('sales.booking.form.unit.pick', { serial: u.serialNo })}
            </button>
            {' '}{t('sales.booking.form.unit', { condition: t(`sales.delivery.form.condition.${u.condition}`), place: u.locationName ?? '' })}
            {u.chassisNo === null || u.chassisNo === u.serialNo ? '' : `, ${t('sales.booking.form.unit.chassis', { chassis: u.chassisNo })}`}
          </li>
        ))}
      </ul>
      {units.hasNextPage ? <button type="button" className="kit-button" onClick={units.fetchNextPage}>{t('kit.table.more')}</button> : null}
    </fieldset>
  );
}

/** The enquiry the booking follows (RAD-235; ADR-007 §12): optional, and only among those this person may read (leads:read, in the
 * scope the server gives). It starts from the enquiry the order's quote came from, and follows the order when that changes; the
 * booking then marks the enquiry converted. The server decides what it may be, so a refusal lands on this field. */
function Enquiry({ quoteId }: { quoteId: string | null }) {
  const { control, setValue } = useFormContext<BookingInput>();
  const chosen = useWatch({ control, name: 'leadId' });
  const leads = useApiList(listLeads, { filter: {} });
  const fromQuote = useApiQuery(getQuote, { id: quoteId ?? '' }, { enabled: quoteId !== null }).data?.leadId ?? null;
  useEffect(() => { setValue('leadId', fromQuote ?? ''); }, [fromQuote, quoteId, setValue]);
  // The quote's enquiry may be past the pages loaded: read it on its own, so the box can name it.
  const listed = leads.items.some((l) => l.id === chosen);
  const extra = useApiQuery(getLead, { id: chosen }, { enabled: chosen !== '' && !listed }).data;
  const name = (n: string | null, phone: string) => n ?? phone;
  // Open ones and the quotation's own, each with when it last came in, so two of one customer's can be told apart.
  const options = [
    ...leads.items.filter((l) => (l.stage !== 'lost' && l.stage !== 'converted') || l.id === chosen || l.id === fromQuote)
      .map((l) => ({ value: l.id, label: t('sales.booking.form.lead.listed', { name: name(l.name, l.phone.masked), stage: t(`crm.stage.${l.stage}`), date: formatDate(indiaDate(new Date(l.lastEnquiryAt))) }) })),
    ...(extra === undefined || listed ? [] : [{ value: extra.id, label: t('sales.booking.form.lead.option', { name: name(extra.name, typeof extra.phone === 'string' ? extra.phone : extra.phone.masked), stage: t(`crm.stage.${extra.stage}`) }) }]),
  ];
  return (
    <>
      <SelectField name="leadId" label={t('sales.booking.form.lead')} hint={t('sales.booking.form.lead.hint')} placeholder={t('sales.booking.form.lead.none')} options={options} />
      {leads.error !== null ? <p role="alert" className="kit-form-alert">{t('sales.booking.form.lead.error')}</p> : null}
      {leads.hasNextPage ? <button type="button" className="kit-button" onClick={leads.fetchNextPage}>{t('kit.table.more')}</button> : null}
    </>
  );
}

const useBookable = (query: string) => useApiSearch(listBookableOrders, query, { params: { filter: {} } });
type OrderRow = ReturnType<typeof useBookable>['items'][number];

/** The order, its line and the unit: the line is the form's value; the order only narrows the choice. Only orders with a
 * numbered one-unit line still to book are offered. `orderId` is the order the screen was opened from. */
function OrderLine({ orderId }: { orderId: string | null }) {
  const { control, setValue } = useFormContext<BookingInput>();
  const orderLineId = useWatch({ control, name: 'orderLineId' });
  const noLine = useFormState({ control, name: 'orderLineId' }).errors.orderLineId !== undefined;
  const [chosen, setChosen] = useState<OrderRow | null>(null);
  const opened = useApiQuery(listBookableOrders, { filter: { orderId: orderId ?? '' }, limit: 1 }, { enabled: orderId !== null }).data?.items[0];
  const picked = chosen ?? opened ?? null;
  const lines = picked?.lines ?? [];
  // A single line is chosen already. Picking in the box chooses it there; this is for the order the page opened with.
  const only = opened?.lines.length === 1 ? opened.lines[0]!.id : null;
  useEffect(() => { if (only !== null) setValue('orderLineId', only, { shouldValidate: true }); }, [only, setValue]);
  // A unit chosen belongs to one line: changing the line leaves nothing of the old choice, or Save would book the old unit
  // while the screen shows the new line (auditor-3 on #308).
  const lineSeen = useRef(orderLineId);
  useEffect(() => {
    if (lineSeen.current !== '' && lineSeen.current !== orderLineId) setValue('serialNo', '');
    lineSeen.current = orderLineId;
  }, [orderLineId, setValue]);
  const mayRead = useMe().permissions;
  const itemId = lines.find((l) => l.id === orderLineId)?.itemId;
  return (
    <>
      <DocPicker label={t('sales.booking.form.order')} hint={t('sales.booking.form.order.hint')} value={picked}
        invalid={picked === null && noLine ? t('sales.booking.form.order.none') : undefined}
        onChange={(o) => {
          setChosen(o);
          setValue('orderLineId', o.lines.length === 1 ? o.lines[0]!.id : '', { shouldValidate: o.lines.length === 1 });
          setValue('serialNo', '');
        }}
        useSearch={useBookable} optionLabel={(o) => t('sales.booking.form.order.option', { number: o.number ?? '', party: o.partyName })} />
      {picked === null ? null : (
        <SelectField name="orderLineId" label={t('sales.booking.form.line')} placeholder={t('sales.booking.form.line.none')}
          options={lines.map((l) => ({ value: l.id, label: t('sales.booking.form.line.option', { name: l.name, sku: l.sku }) }))} />
      )}
      <TextField name="serialNo" label={t('sales.booking.form.serial')} hint={t('sales.booking.form.serial.hint')} autoComplete="off" />
      {itemId === undefined || !mayRead.includes('stock:read') ? null : <Units itemId={itemId} />}
      {mayRead.includes('leads:read') ? <Enquiry quoteId={picked?.quoteId ?? null} /> : null}
    </>
  );
}

/** The form. */
export function BookingForm({ labelledBy, initial, orderId, submit, onSubmit }: {
  orderId: string | null; labelledBy: string; initial: BookingInput; submit: string; onSubmit: (values: BookingValues) => Promise<unknown>;
}) {
  const accounts = useMoneyAccounts();
  return (
    <Form aria-labelledby={labelledBy} schema={bookingSchema} saved={false} messages={BOOKING_MESSAGES} defaultValues={initial} onSubmit={onSubmit}>
      <OrderLine orderId={orderId} />
      <fieldset>
        <legend>{t('sales.booking.form.advance')}</legend>
        <p className="kit-field-hint">{t('sales.booking.form.advance.hint')}</p>
        <TextField name="amount" label={t('sales.booking.advance.amount')} inputMode="decimal" autoComplete="off" />
        {accounts === 'hidden' ? <p role="alert" className="kit-form-alert">{t('sales.booking.advance.account.hidden')}</p> : (
          <SelectField name="accountId" label={t('sales.booking.advance.account')} placeholder={t('sales.booking.advance.account.none')} options={accounts ?? []} />
        )}
        <TextField name="businessDate" label={t('sales.booking.advance.date')} type="date" />
        <TextField name="reference" label={t('books.pay.reference')} hint={t('books.pay.reference.hint')} autoComplete="off" />
      </fieldset>
      {accounts === 'hidden' ? null : <SubmitButton>{submit}</SubmitButton>}
    </Form>
  );
}
