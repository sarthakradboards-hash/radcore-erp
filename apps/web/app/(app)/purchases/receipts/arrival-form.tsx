'use client';
// The form an arrival is written in (RAD-143 on RAD-137's contracts): a placed purchase order, where the accepted goods
// will go, the date, the supplier's own number and a line for each order line that came, with how much. Choosing an order offers its
// lines with what is left to come as the quantity to start from. What may be received (the quantity left, the places' kinds, the
// order being placed) is the server's to say; the form is checked with the contract's own schema.
import { dec } from '@radcore/lib-common';
import { getPurchaseOrder, listPurchaseOrders } from '@radcore/lib-purchasing/contract';
import { useEffect, useRef, useState } from 'react';
import { useFieldArray, useFormContext, useWatch } from 'react-hook-form';
import { SelectField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { ActButton, Form, SubmitButton, useFieldName } from '../../../../components/ui/form/form.tsx';
import { FailedNote } from '../../../../components/ui/page-state.tsx';
import { ApiError } from '../../../../lib/api-client.ts';
import { useApiQuery, useApiSearch } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { asWritten } from '../../admin/decimal.ts';
import { DocPicker } from '../../sales/picked-field.tsx';
import { arrivalSchema, orderLineInfo, type ArrivalInput, type ArrivalLine, type ArrivalValues } from './arrival-values.ts';
import { RECEIPT_MESSAGES, usePlaceChoices } from './shared.tsx';

type OrderRow = { id: string; number: string | null; supplierName: string; businessDate: string };
const usePlacedOrders = (query: string) => useApiSearch(listPurchaseOrders, query, { params: { filter: { status: 'placed' } } });

/** Brings an order's lines in: a choice among the placed orders, and the button that adds its lines. */
function AddOrder({ append, hasLines, fixed, preset }: { append: (lines: ArrivalLine[]) => void; hasLines: boolean; fixed: boolean; preset: string }) {
  const { control, setValue, getValues, getFieldState, formState } = useFormContext<ArrivalInput>();
  // The chooser is a field of the form (its error shows here, not as the kit's "report it" alert for a name nothing shows).
  useFieldName('orderId');
  const chosen = useWatch({ control, name: 'orderId' });
  const [picked, setPicked] = useState(preset);
  const [row, setRow] = useState<OrderRow | null>(null);
  // A change keeps the draft's order: only its own lines can be brought back.
  const orderId = fixed ? chosen : picked;
  const error = getFieldState('orderId', formState).error?.message;
  const read = useApiQuery(getPurchaseOrder, { id: orderId }, { enabled: orderId !== '' });
  const order = read.data;
  const bring = () => {
    // The form's values as they are now: a press and the preset can both arrive in the same pass (auditor-web on #885).
    if (order === undefined || (getValues('orderId') !== '' && getValues('lines').length > 0)) return;
    setValue('orderId', order.id);
    append(order.lines.filter((l) => dec(l.toReceive).gt(0)).map((l) => ({
      orderLineId: l.id, label: `${l.name} (${l.sku})`, received: asWritten(l.toReceive),
      info: orderLineInfo(order, l.id),
    })));
  };
  // "Receive products" on an order arrives here with it chosen: its lines come in once it has loaded, once.
  useEffect(() => { if (preset !== '' && order?.id === preset && picked === preset && chosen === '' && !hasLines) bring(); });
  // An arrival is against one order: once its lines are in, another order's can't be added until they are removed.
  if (chosen !== '' && hasLines) return null;
  return (
    <div className="kit-field">
      {fixed ? <p>{t('inward.form.order.fixed')}</p> : (
        <>
          {/* An order chosen by the page's address has its name from its own read, not from a search. */}
          <DocPicker<OrderRow> label={t('inward.form.order')} hint={t('inward.form.order.hint')} invalid={error}
            value={picked === '' ? null : (row?.id === picked ? row : order ?? null)} onChange={(o) => { setRow(o); setPicked(o.id); }}
            useSearch={usePlacedOrders} optionLabel={(o) => t('inward.form.order.option', { number: o.number ?? '', supplier: o.supplierName })} />
        </>
      )}
      <ActButton missing={orderId === '' ? t('kit.form.pickFirst', { what: t('inward.form.order') }) : undefined} read={{ picked: orderId, query: read }}
        onClick={() => { bring(); setPicked(''); }}>{t('inward.form.order.add')}</ActButton>
    </div>
  );
}

/** Names the order the arrival is against once its lines are in. */
function AgainstOrder({ id }: { id: string }) {
  const order = useApiQuery(getPurchaseOrder, { id }).data;
  return order === undefined ? null : <p>{t('inward.form.against', { number: order.number ?? '', supplier: order.supplierName })}</p>;
}

// One useFieldArray for the lines, shared with the order chooser: a second one on the same name wouldn't see the first's.
function Lines({ fixed, preset }: { fixed: boolean; preset: string }) {
  const { control, getFieldState, formState } = useFormContext<ArrivalInput>();
  // `lines` is a field of the form too: the error for no line shows on the note below, never as the "report it" alert.
  useFieldName('lines');
  const linesError = getFieldState('lines', formState).error?.message;
  const { fields, append, remove } = useFieldArray({ control, name: 'lines' });
  const orderId = useWatch({ control, name: 'orderId' });
  return (
    <>
      <AddOrder append={append} hasLines={fields.length > 0} fixed={fixed} preset={preset} />
      {orderId !== '' && fields.length > 0 ? <AgainstOrder id={orderId} /> : null}
      {fields.map((f, i) => (
        <fieldset key={f.id}>
          <legend>{t('sales.line', { n: String(i + 1) })}: {f.label}</legend>
          <TextField name={`lines.${i}.received`} label={t('inward.form.line.received')} hint={f.info === '' ? undefined : f.info}
            inputMode="decimal" autoComplete="off" />
          <button type="button" className="kit-button" onClick={() => remove(i)}>{t('inward.form.remove', { n: String(i + 1) })}</button>
        </fieldset>
      ))}
      {fields.length === 0 ? <p>{t('inward.form.order.none.lines')}</p> : null}
      {linesError === undefined ? null : <p className="kit-field-error">{linesError}</p>}
    </>
  );
}

/** The form. `initial` is what it starts from. */
export function ArrivalForm({ labelledBy, initial, submit, fixedOrder = false, preset = '', onSubmit }: {
  labelledBy: string; initial: ArrivalInput; submit: string; fixedOrder?: boolean; preset?: string; onSubmit: (values: ArrivalValues) => Promise<unknown>;
}) {
  const accepted = usePlaceChoices(initial.locationId, 'sellable');
  // Told once that the supplier's number is on another receipt, saving again with it says it is a different delivery.
  const warned = useRef<string | null>(null);
  const save = async (v: ArrivalValues) => {
    try {
      await onSubmit(v.supplierRef === warned.current ? { ...v, sameRefOk: true } : v);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'same_supplier_ref') warned.current = v.supplierRef;
      throw e;
    }
  };
  if (!accepted.ready) return <p>{t('loading')}</p>;
  // The only place goods can go is picked already (RAD-278).
  const [only, more] = accepted.options;
  const start = initial.locationId === '' && only !== undefined && more === undefined ? { ...initial, locationId: only.value } : initial;
  return (
    <Form aria-labelledby={labelledBy} schema={arrivalSchema} saved={false} messages={RECEIPT_MESSAGES} defaultValues={start} onSubmit={save}>
      <p>{t('inward.form.intro')}</p>
      <TextField name="businessDate" label={t('inward.form.date')} type="date" />
      <SelectField name="locationId" label={t('inward.form.place')} placeholder={t('inward.form.place.none')} options={accepted.options} />
      {accepted.error === null ? null : <FailedNote error={accepted.error} retry={accepted.retry} />}
      <TextField name="supplierRef" label={t('inward.form.supplierRef')} hint={t('inward.form.supplierRef.hint')} autoComplete="off" />
      <TextAreaField name="notes" label={t('inward.form.notes')} />
      <Lines fixed={fixedOrder} preset={preset} />
      <SubmitButton>{submit}</SubmitButton>
    </Form>
  );
}
