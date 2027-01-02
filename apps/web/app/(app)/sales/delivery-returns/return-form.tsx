'use client';
// The form a delivery return is written in (RAD-125 on RAD-112's contract): a posted delivery, the place the goods go back
// into, a date, notes, and a line for each delivery line coming back, naming the quantity, the batches it goes back into (the
// ones it left with) and, for a serialised item, the serials. What may come back (the quantity not yet invoiced or returned,
// the batches, the serials) is the server's to say: the screen offers what the delivery's own line says it left with, and the
// form is checked with the contract's own schema.
import { dec } from '@radcore/lib-common';
import { listDeliveries, getDelivery } from '@radcore/lib-sales/contract';
import { useEffect, useRef, useState } from 'react';
import { useController, useFieldArray, useFormContext, useWatch } from 'react-hook-form';
import { TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { ActButton, Form, SubmitButton, useBoxError } from '../../../../components/ui/form/form.tsx';
import { useApiQuery, useApiSearch } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { DocPicker } from '../picked-field.tsx';
import { asQuantity } from '../../admin/decimal.ts';
import { RETURN_MESSAGES, ReturnPlaceField, usePlaces } from '../deliveries/shared.tsx';
import { Conditions } from './conditions.tsx';
import { saidOf } from './condition-values.ts';
import './return-form.css';
import { batchKey, returnIssues, returnLines, returnSchema, type ReturnInput, type ReturnLineInput, type ReturnValues } from './return-values.ts';

const usePostedDeliveries = (query: string) => useApiSearch(listDeliveries, query, { params: { filter: { status: 'posted' } } });
type DeliveryRow = ReturnType<typeof usePostedDeliveries>['items'][number];

/** Brings a delivery's lines in: a choice among the posted deliveries, and the button that adds its lines. */
function AddDelivery({ append, hasLines }: { append: (lines: ReturnLineInput[]) => void; hasLines: boolean }) {
  const { control, setValue } = useFormContext<ReturnInput>();
  const chosen = useWatch({ control, name: 'deliveryId' });
  const [picked, setPicked] = useState<DeliveryRow | null>(null);
  const read = useApiQuery(getDelivery, { id: picked?.id ?? '' }, { enabled: picked !== null });
  const delivery = read.data;
  // A return takes goods back from one delivery: once its lines are in, another's can't be added until they are removed.
  if (chosen !== '' && hasLines) return null;
  return (
    <div className="kit-field">
      <DocPicker label={t('sales.return.form.delivery')} hint={t('sales.return.form.delivery.hint')} value={picked} onChange={setPicked}
        useSearch={usePostedDeliveries} optionLabel={(d) => t('sales.return.form.delivery.option', { number: d.number ?? '', party: d.partyName })} />
      <ActButton missing={picked === null ? t('kit.form.pickFirst', { what: t('sales.return.form.delivery') }) : undefined} read={{ picked: picked?.id ?? '', query: read }}
        onClick={() => {
          if (delivery === undefined) return;
          setValue('deliveryId', delivery.id);
          append(returnLines(delivery));
          setPicked(null);
        }}>{t('sales.return.form.delivery.add')}</ActButton>
    </div>
  );
}

/** The serials of the delivery line, to tick the ones coming back; the quantity follows what is ticked. */
function Serials({ index, serials }: { index: number; serials: readonly string[] }) {
  const { getValues, setValue } = useFormContext<ReturnInput>();
  const { field } = useController<ReturnInput, `lines.${number}.serials`>({ name: `lines.${index}.serials` });
  const picked: readonly string[] = field.value;
  const { invalid, error } = useBoxError(`lines.${index}.serials`);
  return (
    <fieldset>
      <legend>{t('sales.return.form.serials')}</legend>
      <p>{t('sales.return.form.serials.picked', { n: String(picked.length) })}</p>
      <ul className="admin-checklist">
        {serials.map((s) => (
          <li key={s}>
            <label className="admin-grant">
              <input type="checkbox" {...invalid} checked={picked.includes(s)}
                onChange={() => {
                  const next = picked.includes(s) ? picked.filter((x) => x !== s) : [...picked, s];
                  field.onChange(next);
                  setValue(`lines.${index}.conditions`, saidOf(next, getValues(`lines.${index}.conditions`)));
                  // Nothing ticked is nothing coming back, so the line is left out again.
                  setValue(`lines.${index}.qty`, next.length === 0 ? '' : String(next.length));
                }} />
              <span>{s}</span>
            </label>
          </li>
        ))}
      </ul>
      {error}
      <Conditions name={`lines.${index}.conditions`} />
    </fieldset>
  );
}

/** One line's picks, from the delivery line it takes back: a quantity box for each batch it left with, and its serials. */
function Picks({ index, deliveryId, deliveryLineId }: { index: number; deliveryId: string; deliveryLineId: string }) {
  const delivery = useApiQuery(getDelivery, { id: deliveryId }, { enabled: deliveryId !== '' }).data;
  const source = delivery?.lines.find((l) => l.id === deliveryLineId);
  const { control, setValue } = useFormContext<ReturnInput>();
  const qty = useWatch({ control, name: `lines.${index}.qty` });
  // One batch takes whatever the line says.
  const only = source?.batches.length === 1 ? batchKey(source.batches[0]!.batchId) : null;
  useEffect(() => {
    if (only !== null) setValue(`lines.${index}.pick.${only}`, qty);
  }, [only, qty, index, setValue]);
  if (source === undefined) return <p>{t('loading')}</p>;
  const out = source.qtyToInvoice;
  return (
    <>
      <p>{dec(out).gt(0) ? t('sales.return.form.out', { qty: asQuantity(out) }) : t('sales.return.form.out.none')}</p>
      <fieldset>
        <legend>{t('sales.return.form.batches')}</legend>
        <p className="kit-field-hint">{t('sales.return.form.batches.hint')}</p>
        {source.batches.map((b, n) => (
          <TextField key={batchKey(b.batchId)} name={`lines.${index}.pick.${batchKey(b.batchId)}`} inputMode="decimal" autoComplete="off"
            label={t('sales.return.form.batch', {
              batch: b.batchNo !== null ? t('sales.return.form.batch.no', { no: b.batchNo })
                : b.batchId === null ? t('sales.return.form.batch.unknown') : t('sales.return.form.batch.n', { n: String(n + 1) }),
              left: asQuantity(b.qty),
            })} />
        ))}
      </fieldset>
      {source.serials.length === 0 ? null : <Serials index={index} serials={source.serials} />}
    </>
  );
}

/** Names the delivery the goods come back from once its lines are in, so the wrong one isn't returned. */
function AgainstDelivery({ id }: { id: string }) {
  const delivery = useApiQuery(getDelivery, { id }).data;
  return delivery === undefined ? null : <p>{t('sales.return.form.against', { number: delivery.number ?? '', party: delivery.partyName })}</p>;
}

// One useFieldArray for the lines, shared with the delivery chooser: a second one on the same name wouldn't see the first's.
function Lines() {
  const { control, setFocus } = useFormContext<ReturnInput>();
  const { fields, append, remove } = useFieldArray({ control, name: 'lines' });
  const deliveryId = useWatch({ control, name: 'deliveryId' });
  // Where the keyboard goes once the lines have changed: a line's quantity, or "Add its lines" when none is left.
  const next = useRef<number | null>(null);
  const adder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const at = next.current;
    if (at === null) return;
    next.current = null;
    if (fields.length > 0) setFocus(`lines.${Math.min(at, fields.length - 1)}.qty`);
    else adder.current?.querySelector<HTMLElement>('input, button')?.focus();
  }, [fields, setFocus]);
  return (
    <>
      <div ref={adder}><AddDelivery append={(lines) => { next.current = 0; append(lines); }} hasLines={fields.length > 0} /></div>
      {deliveryId === '' || fields.length === 0 ? null : <AgainstDelivery id={deliveryId} />}
      {fields.map((f, i) => (
        <fieldset key={f.id} className="return-line">
          <legend>{t('sales.line', { n: String(i + 1) })}: {f.label}</legend>
          <TextField name={`lines.${i}.qty`} label={t('sales.return.form.line.qty')} inputMode="decimal" autoComplete="off" />
          <Picks index={i} deliveryId={deliveryId} deliveryLineId={f.deliveryLineId} />
          <button type="button" className="kit-button" onClick={() => { next.current = i; remove(i); }}>{t('sales.return.form.remove', { n: String(i + 1) })}</button>
        </fieldset>
      ))}
      {fields.length === 0 ? <p>{t('sales.return.form.lines.none')}</p> : null}
    </>
  );
}

/** The form. `initial` is what it starts from. */
export function ReturnForm({ labelledBy, initial, submit, onSubmit }: {
  labelledBy: string; initial: ReturnInput; submit: string; onSubmit: (values: ReturnValues) => Promise<unknown>;
}) {
  const places = usePlaces(initial.locationId);
  if (!places.settled) return <p>{t('loading')}</p>;
  return (
    <Form aria-labelledby={labelledBy} schema={returnSchema} saved={false} messages={RETURN_MESSAGES} mapIssues={returnIssues} defaultValues={initial} onSubmit={onSubmit}>
      <ReturnPlaceField current={initial.locationId} label={t('sales.return.form.place')} placeholder={t('sales.return.form.place.none')} />
      <TextField name="businessDate" label={t('sales.date')} type="date" />
      <TextAreaField name="reason" label={t('sales.return.form.reason')} />
      <TextAreaField name="notes" label={t('sales.notes')} />
      <Lines />
      <SubmitButton>{submit}</SubmitButton>
    </Form>
  );
}
