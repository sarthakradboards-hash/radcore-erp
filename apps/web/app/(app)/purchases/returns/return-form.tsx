'use client';
// The supplier return draft form (RAD-143 on RAD-140's createSupplierReturn / updateSupplierReturn): rejects going back to their
// supplier, out of a rejects place, with the reason the debit note prints. Lines are added from a posted goods receipt of the
// supplier's: each of its lines that had rejects, ready to send back all its rejected goods (boxes and units can be lowered).
// The server splits each line into its unbilled and billed parts and words the debit note; the screen adds up only quantities.
import { findParties } from '@radcore/lib-accounts/contract';
import { getGoodsReceipt, listGoodsReceipts } from '@radcore/lib-purchasing/contract';
import { listLocations, listStockUnits } from '@radcore/lib-stock/contract';
import { useEffect, useRef, useState } from 'react';
import { useController, useFieldArray, useFormContext, useWatch } from 'react-hook-form';
import { SelectField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton, useBoxError } from '../../../../components/ui/form/form.tsx';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { useApiList, useApiQuery, useApiSearch } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { asQuantity } from '../../admin/decimal.ts';
import { DocPicker, PickedField } from '../../sales/picked-field.tsx';
import { ReadFailed, RETURN_MESSAGES } from '../shared.tsx';
import { returnable } from './returnable.ts';
import { returnSchema, type ReturnInput, type ReturnLineInput } from './return-values.ts';

const useSuppliers = (query: string) => useApiSearch(findParties, query, { params: { filter: { buysFrom: true, active: true } } });

function RejectsPlace() {
  const { control } = useFormContext<ReturnInput>();
  const current = useWatch({ control, name: 'locationId' });
  // shortcut: the first 50 rejects places, as there are a handful per company; a search is owed past that.
  const places = useApiList(listLocations, { filter: { kind: 'rejected', status: 'active' } }, { limit: 50 });
  const options = places.items.map((p) => ({ value: p.id, label: p.name }));
  if (current !== '' && !options.some((o) => o.value === current)) options.push({ value: current, label: t('purchases.return.place.saved') });
  return <SelectField name="locationId" label={t('purchases.return.place')} hint={t('purchases.return.place.hint')}
    placeholder={t('purchases.return.place.pick')} options={options} />;
}

type Picked = { id: string; number: string | null; orderNumber: string | null; businessDate: string };

/** Adds a line for each line of a posted receipt with rejects, or with units now in the chosen rejects place (a vehicle
 * the customer gave back, D-036), ready to send all of them back. */
function AddFromReceipt({ onAdd, from }: { onAdd: (l: ReturnLineInput) => void; from: Picked | undefined }) {
  const { control } = useFormContext<ReturnInput>();
  const supplierId = useWatch({ control, name: 'supplierId' });
  const onReturn = useWatch({ control, name: 'lines' }).map((l) => l.receiptLineId);
  const placeId = useWatch({ control, name: 'locationId' });
  // shortcut: a place holding over 200 units offers only what was rejected; a rejects place holds few.
  const inPlace = useApiList(listStockUnits, { filter: { locationId: placeId } }, { limit: 200, enabled: placeId !== '' });
  // Only to say that there is none: the picker searches the server for the one to add.
  const any = useApiList(listGoodsReceipts, { filter: { supplierId, status: 'posted' } }, { limit: 1, enabled: supplierId !== '' });
  const useReceipts = (query: string) => useApiSearch(listGoodsReceipts, query, { params: { filter: { supplierId, status: 'posted' } } });
  const [picked, setPicked] = useState<Picked | null>(from ?? null);
  const read = useApiQuery(getGoodsReceipt, { id: picked?.id ?? '' }, { enabled: picked !== null });
  const receipt = read.data;
  // A receipt picked for the last supplier goes with them (auditor-3 on #406).
  const seen = useRef(supplierId);
  useEffect(() => { if (seen.current !== supplierId) { seen.current = supplierId; setPicked(null); } }, [supplierId]);
  if (supplierId === '') return <p>{t('purchases.return.pickSupplierFirst')}</p>;
  const read200 = placeId !== '' && !inPlace.isPending && inPlace.error === null && !inPlace.hasNextPage;
  const sendable = (receipt?.lines ?? []).flatMap((l) => {
    const o = returnable(l, read200 ? inPlace.items : null);
    return o === null ? [] : [{ l, ...o }];
  });
  // A receipt line already on this return isn't offered again: one line each, as the server counts it.
  const offered = sendable.filter(({ l }) => !onReturn.includes(l.id));
  const units = (receipt?.lines ?? []).some((l) => l.serials.length > 0);
  const none = !units ? 'purchases.return.noRejects' : placeId === '' ? 'purchases.return.noRejects.pickPlace'
    : read200 ? 'purchases.return.noneInPlace' : 'purchases.return.noRejects';
  return (
    <div>
      {any.items.length === 0 ? (any.error !== null ? <ReadFailed message={t('purchases.return.noReceipts.failed')} retry={any.refetch} />
        : <p>{any.isPending ? t('loading') : t('purchases.return.noReceipts')}</p>) : (
        <DocPicker label={t('purchases.return.fromReceipt')} hint={t('purchases.pick.hint')} value={picked} onChange={setPicked}
          useSearch={useReceipts} optionLabel={(r) => `${r.number ?? ''}, ${r.orderNumber ?? ''}`} />
      )}
      {receipt === undefined && read.error !== null ? <ReadFailed message={t('purchases.pick.receiptFailed')} retry={() => void read.refetch()} /> : null}
      {units && inPlace.error !== null ? <ReadFailed message={t('purchases.return.units.failed')} retry={inPlace.refetch} /> : null}
      {receipt === undefined || (offered.length === 0 && sendable.length > 0) ? null : offered.length === 0 ? <p>{units && placeId !== '' && inPlace.isPending ? t('loading') : t(none)}</p> : (
        <ul>
          {offered.map(({ l, qty, held, batches, serials }) => (
            <li key={l.id}>
              {t(held ? 'purchases.return.heldOn' : 'purchases.return.rejectedOn', { name: `${l.name} (${l.sku})`, qty: asQuantity(qty) })}{' '}
              <button type="button" className="kit-button" onClick={() => onAdd({ receiptLineId: l.id,
                label: `${l.name} (${l.sku}), ${receipt.number ?? ''}`, batchOptions: batches, serialOptions: serials,
                batches: Object.fromEntries(batches.map((b) => [b.batchId, b.qty])), serials })}>{t('purchases.return.addLine')}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Units({ index, options }: { index: number; options: readonly string[] }) {
  const { field } = useController<ReturnInput, `lines.${number}.serials`>({ name: `lines.${index}.serials` });
  const picked: readonly string[] = field.value;
  const { invalid, error } = useBoxError(`lines.${index}.serials`);
  return (
    <fieldset>
      <legend>{t('purchases.return.units')}</legend>
      <ul className="admin-checklist">
        {options.map((s) => (
          <li key={s}>
            <label className="admin-grant">
              <input type="checkbox" {...invalid} checked={picked.includes(s)}
                onChange={() => field.onChange(picked.includes(s) ? picked.filter((x) => x !== s) : [...picked, s])} />
              <span>{s}</span>
            </label>
          </li>
        ))}
      </ul>
      {error}
    </fieldset>
  );
}

function Lines({ from }: { from: Picked | undefined }) {
  const { control } = useFormContext<ReturnInput>();
  const { fields, append, remove, replace } = useFieldArray({ control, name: 'lines' });
  // Another supplier's receipts can't be on this return, so changing the supplier empties its lines (auditor-3 on #404's form);
  // not on the first render, so a saved draft keeps its own.
  const supplierId = useWatch({ control, name: 'supplierId' });
  const seen = useRef(supplierId);
  useEffect(() => {
    if (seen.current === supplierId) return;
    seen.current = supplierId;
    replace([]);
  }, [supplierId, replace]);
  return (
    <>
      <AddFromReceipt onAdd={(l) => append(l)} from={from} />
      {fields.map((f, i) => (
        <fieldset key={f.id}>
          <legend>{t('purchases.return.line', { n: String(i + 1), label: f.label })}</legend>
          {f.batchOptions.map((b) => (
            <TextField key={b.batchId} name={`lines.${i}.batches.${b.batchId}`} inputMode="decimal" autoComplete="off"
              label={b.qty === '' ? t('purchases.return.batch.saved', { batch: b.batchNo }) : t('purchases.return.batch', { batch: b.batchNo, qty: asQuantity(b.qty) })} />
          ))}
          {f.serialOptions.length === 0 ? null : <Units index={i} options={f.serialOptions} />}
          <button type="button" className="kit-button" onClick={() => remove(i)}>{t('purchases.return.removeLine', { n: String(i + 1) })}</button>
        </fieldset>
      ))}
    </>
  );
}

export function ReturnForm({ labelledBy, initial, supplier, receipt, onSubmit }: {
  labelledBy: string; initial: ReturnInput; supplier?: { id: string; name: string }; receipt?: Picked;
  onSubmit: (v: import('zod').output<typeof returnSchema>) => Promise<void>;
}) {
  const { permissions } = useMe();
  return (
    <Form aria-labelledby={labelledBy} schema={returnSchema} saved={false} messages={RETURN_MESSAGES} defaultValues={initial} onSubmit={onSubmit}>
      {supplier === undefined
        ? <PickedField name="supplierId" label={t('purchases.order.supplier')} initial={null} useSearch={useSuppliers} optionLabel={(p) => p.name} />
        : <p>{t('purchases.return.supplier', { name: supplier.name })}</p>}
      <TextField name="businessDate" label={t('purchases.order.date')} type="date" />
      <RejectsPlace />
      <TextAreaField name="reason" label={t('purchases.return.reason')} hint={t('purchases.return.reason.hint')} />
      <TextAreaField name="notes" label={t('purchases.order.notes')} />
      {permissions.includes('cost:read') ? null : <p role="note" className="admin-notice">{t('purchases.return.billedNeedsCost')}</p>}
      <Lines from={receipt} />
      <SubmitButton>{t('purchases.return.save')}</SubmitButton>
    </Form>
  );
}
