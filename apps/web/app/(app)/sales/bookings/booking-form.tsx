'use client';
// The form a booking is written in (RAD-127 on RAD-117's contract): a confirmed order and its one-vehicle line, the unit, and the
// advance. The unit is typed as a serial number; with a place chosen, the units on hand there (with what is promised to this
// order line) are offered to pick from, a convenience the server checks again (unit_held, unit_unavailable). The read is the
// stock-by-place one (stock:read): a person without it can still type the serial number.
import { dec } from '@radcore/lib-common';
import { getLead, listLeads } from '@radcore/lib-crm/contract';
import { getOrder, getQuote, listOrders } from '@radcore/lib-sales/contract';
import { getOnHand } from '@radcore/lib-stock/contract';
import { useEffect, useRef, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { SelectField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { useApiList, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { usePlaces } from '../deliveries/shared.tsx';
import { useMoneyAccounts } from '../money-accounts.ts';
import { bookingSchema, type BookingInput, type BookingValues } from './booking-values.ts';
import { BOOKING_MESSAGES } from './shared.ts';

/** The serial number, and the units at a place to pick it from. */
function Units({ itemId, orderLineId }: { itemId: string; orderLineId: string }) {
  const { setValue } = useFormContext<BookingInput>();
  const places = usePlaces('');
  const [place, setPlace] = useState('');
  const stock = useApiQuery(getOnHand, { itemId, locationId: place, forDocument: `sales_order_lines:${orderLineId}`, limit: 200 }, { enabled: place !== '' });
  // A demo unit goes on test rides, not on a booking (new or used units are bookable): the server decides, this just doesn't offer it.
  const units = (stock.data?.units?.items ?? []).filter((u) => u.condition !== 'demo');
  return (
    <>
      <TextField name="serialNo" label={t('sales.booking.form.serial')} hint={t('sales.booking.form.serial.hint')} autoComplete="off" />
      {!places.ready ? null : (
        <div className="kit-field">
          <label htmlFor="booking-place">{t('sales.booking.form.place')}</label>
          <select id="booking-place" value={place} onChange={(e) => setPlace(e.target.value)}>
            <option value="">{t('sales.booking.form.place.none')}</option>
            {places.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
      )}
      {place === '' ? null : stock.error !== null ? <p role="alert" className="kit-form-alert">{t('sales.booking.form.units.error')}</p> : (
        <fieldset>
          <legend>{t('sales.booking.form.units')}</legend>
          {stock.data !== undefined && units.length === 0 ? <p>{t('sales.booking.form.units.none')}</p> : null}
          <ul className="admin-checklist">
            {units.map((u) => (
              <li key={u.serialNo}>
                <button type="button" className="kit-button" onClick={() => setValue('serialNo', u.serialNo, { shouldValidate: true })}>
                  {t('sales.booking.form.unit.pick', { serial: u.serialNo })}
                </button>
                {' '}{t('sales.booking.form.unit', { serial: u.chassisNo ?? u.serialNo, condition: t(`sales.delivery.form.condition.${u.condition}`) })}
                {u.heldForThis ? `, ${t('sales.booking.form.unit.held')}` : ''}
              </li>
            ))}
          </ul>
        </fieldset>
      )}
    </>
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
  const options = [
    ...leads.items.filter((l) => l.stage !== 'lost' || l.id === chosen)
      .map((l) => ({ value: l.id, label: t('sales.booking.form.lead.option', { name: name(l.name, l.phone.masked), stage: t(`crm.stage.${l.stage}`) }) })),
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

/** The order and its line: the line is the form's value; the order only narrows the choice. */
function OrderLine() {
  const { control, setValue } = useFormContext<BookingInput>();
  const orderLineId = useWatch({ control, name: 'orderLineId' });
  const [orderId, setOrderId] = useState('');
  // A line, and the unit chosen for it, belong to one order and one line: changing either leaves nothing of the old choice, or Save
  // would book the old line while the screen shows the new one (auditor-3 on #308).
  const lineSeen = useRef(orderLineId);
  useEffect(() => {
    if (lineSeen.current !== orderLineId) setValue('serialNo', '');
    lineSeen.current = orderLineId;
  }, [orderLineId, setValue]);
  const mayReadLeads = useMe().permissions.includes('leads:read');
  const orders = useApiList(listOrders, { filter: { status: 'confirmed' } });
  const order = useApiQuery(getOrder, { id: orderId }, { enabled: orderId !== '' }).data;
  // A booking holds one unit: only a line of quantity 1 can be booked.
  const lines = order?.lines.filter((l) => dec(l.qty).eq(1)) ?? [];
  const itemId = lines.find((l) => l.id === orderLineId)?.itemId;
  return (
    <>
      <div className="kit-field">
        <label htmlFor="booking-order">{t('sales.booking.form.order')}</label>
        <p className="kit-field-hint">{t('sales.booking.form.order.hint')}</p>
        <select id="booking-order" value={orderId} onChange={(e) => { setOrderId(e.target.value); setValue('orderLineId', ''); setValue('serialNo', ''); }}>
          <option value="">{t('sales.booking.form.order.none')}</option>
          {orders.items.map((o) => (
            <option key={o.id} value={o.id}>{t('sales.booking.form.order.option', { number: o.number ?? '', party: o.partyName })}</option>
          ))}
        </select>
        {orders.hasNextPage ? <button type="button" className="kit-button" onClick={orders.fetchNextPage}>{t('kit.table.more')}</button> : null}
        {!orders.isPending && orders.items.length === 0 ? <p>{t('sales.booking.form.order.none.left')}</p> : null}
      </div>
      {order !== undefined && lines.length === 0 ? <p>{t('sales.booking.form.line.empty')}</p> : null}
      {lines.length === 0 ? null : (
        <SelectField name="orderLineId" label={t('sales.booking.form.line')} placeholder={t('sales.booking.form.line.none')}
          options={lines.map((l) => ({ value: l.id, label: t('sales.booking.form.line.option', { name: l.name, sku: l.sku }) }))} />
      )}
      {order === undefined || itemId === undefined ? null : (
        <p>{t('sales.booking.form.against', { number: order.number ?? '', party: order.partyName })}</p>
      )}
      {itemId === undefined ? null : <Units itemId={itemId} orderLineId={orderLineId} />}
      {mayReadLeads ? <Enquiry quoteId={order?.quoteId ?? null} /> : null}
    </>
  );
}

/** The form. */
export function BookingForm({ labelledBy, initial, submit, onSubmit }: {
  labelledBy: string; initial: BookingInput; submit: string; onSubmit: (values: BookingValues) => Promise<unknown>;
}) {
  const accounts = useMoneyAccounts();
  return (
    <Form aria-labelledby={labelledBy} schema={bookingSchema} saved={false} messages={BOOKING_MESSAGES} defaultValues={initial} onSubmit={onSubmit}>
      <OrderLine />
      <fieldset>
        <legend>{t('sales.booking.form.advance')}</legend>
        <p className="kit-field-hint">{t('sales.booking.form.advance.hint')}</p>
        <TextField name="amount" label={t('sales.booking.advance.amount')} inputMode="decimal" autoComplete="off" />
        {accounts === 'hidden' ? <p role="alert" className="kit-form-alert">{t('sales.booking.advance.account.hidden')}</p> : (
          <SelectField name="accountId" label={t('sales.booking.advance.account')} placeholder={t('sales.booking.advance.account.none')} options={accounts ?? []} />
        )}
        <TextField name="businessDate" label={t('sales.booking.advance.date')} type="date" />
      </fieldset>
      {accounts === 'hidden' ? null : <SubmitButton>{submit}</SubmitButton>}
    </Form>
  );
}
