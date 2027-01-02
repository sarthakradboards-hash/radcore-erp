'use client';
// The form a test ride is scheduled in (RAD-127 on RAD-117's contract): a lead, the model and the demo unit, and when. The unit is
// typed as a serial number; the model's demo units are offered to pick from, wherever they are, a convenience the server
// checks again (`not_demo`). The read is the stock one (stock:read): a person without it can still type the serial number.
import { formatDate, indiaDate } from '@radcore/lib-common';
import { listLeads } from '@radcore/lib-crm/contract';
import { listItems, listStockUnits } from '@radcore/lib-stock/contract';
import { useEffect, useRef } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { SelectField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { ApiError } from '../../../../lib/api-client.ts';
import { useApiList, useApiSearch } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { PickedField } from '../picked-field.tsx';
import { rideSchema, type RideInput, type RideValues } from './ride-values.ts';
import { RIDE_MESSAGES } from './shared.ts';

const useItems = (query: string) => useApiSearch(listItems, query, { params: { filter: { active: true } } });

/** The leads to choose from (leads:read): by name, with the phone as masked as the list gives it. */
function LeadField() {
  const leads = useApiList(listLeads, { filter: {} });
  // Not buying (lost) leads take no ride.
  const open = leads.items.filter((l) => l.stage !== 'lost');
  // A refused read is not "no leads": a person without leads:read is told so (e2e-2 on #309).
  if (leads.error !== null) {
    return <p role="alert" className="kit-form-alert">{t(leads.error instanceof ApiError && leads.error.status === 403 ? 'sales.ride.form.lead.forbidden' : 'sales.ride.form.lead.error')}</p>;
  }
  return (
    <>
      <SelectField name="leadId" label={t('sales.ride.form.lead')} hint={t('sales.ride.form.lead.hint')} placeholder={t('sales.ride.form.lead.none')}
        options={open.map((l) => ({ value: l.id, label: t('sales.ride.form.lead.option', { name: l.name ?? t('sales.ride.form.lead.unnamed.dated', { date: formatDate(indiaDate(new Date(l.lastEnquiryAt))) }), phone: l.phone.masked }) }))} />
      {leads.hasNextPage ? <button type="button" className="kit-button" onClick={leads.fetchNextPage}>{t('kit.table.more')}</button> : null}
      {!leads.isPending && !leads.hasNextPage && open.length === 0 ? <p>{t('sales.ride.form.lead.empty')}</p> : null}
    </>
  );
}

/** The serial number, and the model's demo units, each with its place. */
function Units() {
  const { control, setValue } = useFormContext<RideInput>();
  const itemId = useWatch({ control, name: 'itemId' });
  const chosen = useWatch({ control, name: 'serialNo' });
  const mayRead = useMe().permissions.includes('stock:read');
  // A serial number belongs to one model: another model leaves nothing of the old unit (auditor-3 on #309). Not on the first render.
  const itemSeen = useRef(itemId);
  useEffect(() => {
    if (itemSeen.current !== itemId) setValue('serialNo', '');
    itemSeen.current = itemId;
  }, [itemId, setValue]);
  const units = useApiList(listStockUnits, { filter: { itemId, free: 'ride' } }, { enabled: mayRead && itemId !== '' });
  return (
    <>
      <TextField name="serialNo" label={t('sales.ride.form.serial')} hint={t('sales.ride.form.serial.hint')} autoComplete="off" />
      {itemId === '' || !mayRead ? null : units.error !== null ? <p role="alert" className="kit-form-alert">{t('sales.ride.form.units.error')}</p> : (
        <fieldset>
          <legend>{t('sales.ride.form.units')}</legend>
          {!units.isPending && units.items.length === 0 ? <p>{t('sales.ride.form.units.none')}</p> : null}
          <ul className="admin-checklist">
            {units.items.map((u) => (
              <li key={u.id}>
                <button type="button" className="kit-button" aria-pressed={chosen === u.serialNo} onClick={() => setValue('serialNo', u.serialNo, { shouldValidate: true })}>
                  {t('sales.ride.form.unit.pick', { serial: u.serialNo })}
                </button>
                {' '}{t('sales.ride.form.unit', { place: u.locationName ?? '' })}
              </li>
            ))}
          </ul>
          {units.hasNextPage ? <button type="button" className="kit-button" onClick={units.fetchNextPage}>{t('kit.table.more')}</button> : null}
        </fieldset>
      )}
    </>
  );
}

/** The form. */
export function RideForm({ labelledBy, initial, submit, onSubmit }: {
  labelledBy: string; initial: RideInput; submit: string; onSubmit: (values: RideValues) => Promise<unknown>;
}) {
  return (
    <Form aria-labelledby={labelledBy} schema={rideSchema} saved={false} messages={RIDE_MESSAGES} defaultValues={initial} onSubmit={onSubmit}>
      <LeadField />
      <PickedField name="itemId" label={t('sales.ride.form.item')} hint={t('sales.ride.form.item.hint')} initial={null}
        useSearch={useItems} optionLabel={(i) => i.name} optionDetail={(i) => i.sku} />
      <Units />
      <TextField name="scheduledAt" label={t('sales.ride.form.when')} hint={t('sales.ride.form.when.hint')} type="datetime-local" />
      <TextAreaField name="note" label={t('sales.ride.form.note')} />
      <SubmitButton>{submit}</SubmitButton>
    </Form>
  );
}
