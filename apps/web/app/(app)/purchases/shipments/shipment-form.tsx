'use client';
// An import shipment's boxes (RAD-278, D-001): the bill of lading, the overseas goods receipts that came in it, and what
// bringing them cost. The server checks the receipts and shares the costs; nothing is posted.
import { indiaDate } from '@radcore/lib-common';
import { createImportShipment, listGoodsReceipts, SHIPMENT_COSTS } from '@radcore/lib-purchasing/contract';
import { useState } from 'react';
import { useFieldArray, useFormContext } from 'react-hook-form';
import { z } from 'zod';
import { SelectField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { useApiSearch } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { DocPicker } from '../../sales/picked-field.tsx';
import { focusSoon } from '../../sales/text-rows.tsx';
import { PURCHASE_MESSAGES } from '../shared.tsx';

const schema = z.object({
  businessDate: z.string().min(1, t('purchases.shipment.date.needed')),
  reference: z.string().trim().min(1, t('purchases.shipment.reference.needed')).max(60),
  notes: z.string().max(500),
  receipts: z.array(z.object({ receiptId: z.string(), label: z.string() })).min(1, t('purchases.shipment.receipts.needed')),
  costs: z.array(z.object({ kind: z.enum(SHIPMENT_COSTS), amount: z.string().regex(/^\d+(\.\d{1,2})?$/, t('purchases.shipment.amount.format')),
    note: z.string().max(200) })),
});
export type ShipmentValues = z.input<typeof schema>;
export const blankShipment = (): ShipmentValues => ({ businessDate: indiaDate(new Date()), reference: '', notes: '', receipts: [], costs: [] });

/** The form's values as the contract takes them. */
const toInput = (v: z.output<typeof schema>) => createImportShipment.input.parse({
  businessDate: v.businessDate, reference: v.reference, notes: v.notes.trim() === '' ? null : v.notes,
  receiptIds: v.receipts.map((r) => r.receiptId), costs: v.costs.map((c) => ({ ...c, note: c.note.trim() === '' ? null : c.note })),
});

const useReceipts = (query: string) => useApiSearch(listGoodsReceipts, query, { params: { filter: { status: 'posted' } } });

function Receipts() {
  const { control } = useFormContext<ShipmentValues>();
  const { fields, append, remove } = useFieldArray({ control, name: 'receipts' });
  const [picked, setPicked] = useState<null>(null);
  // Focus goes to the row that took the removed one's place, or else to the picker.
  const removeAt = (i: number) => { remove(i); focusSoon(fields.length < 2 ? '[data-add-receipt] input' : `[data-receipt="${Math.min(i, fields.length - 2)}"]`); };
  return (
    <fieldset>
      <legend>{t('purchases.shipment.receipts')}</legend>
      <div data-add-receipt>
      <DocPicker label={t('purchases.shipment.addReceipt')} hint={t('purchases.shipment.addReceipt.hint')} value={picked}
        onChange={(r: { id: string; number: string | null; orderNumber: string | null } | null) => {
          setPicked(null);
          if (r !== null && !fields.some((f) => f.receiptId === r.id)) append({ receiptId: r.id, label: `${r.number ?? ''}, ${r.orderNumber ?? ''}` });
        }}
        useSearch={useReceipts} optionLabel={(r) => `${r.number ?? ''}, ${r.orderNumber ?? ''}`} />
      </div>
      <ul>
        {fields.map((f, i) => (
          <li key={f.id}>
            {f.label} <button type="button" className="kit-button" data-receipt={i} onClick={() => removeAt(i)}>{t('purchases.shipment.remove', { what: f.label })}</button>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

function Costs() {
  const { control } = useFormContext<ShipmentValues>();
  const { fields, append, remove } = useFieldArray({ control, name: 'costs' });
  const removeAt = (i: number) => { remove(i); focusSoon(fields.length < 2 ? '[data-add-cost]' : `[data-cost="${Math.min(i, fields.length - 2)}"]`); };
  const kinds = SHIPMENT_COSTS.map((k) => ({ value: k, label: t(`purchases.shipment.kind.${k}`) }));
  return (
    <fieldset>
      <legend>{t('purchases.shipment.costs')}</legend>
      {fields.map((f, i) => (
        <fieldset key={f.id} data-cost={i} tabIndex={-1}>
          <legend>{t('purchases.shipment.cost', { n: String(i + 1) })}</legend>
          <SelectField name={`costs.${i}.kind`} label={t('purchases.shipment.cost.kind')} options={kinds} />
          <TextField name={`costs.${i}.amount`} label={t('purchases.shipment.cost.amount')} inputMode="decimal" autoComplete="off" />
          <TextField name={`costs.${i}.note`} label={t('purchases.shipment.cost.note')} />
          <button type="button" className="kit-button" onClick={() => removeAt(i)}>{t('purchases.shipment.remove', { what: t('purchases.shipment.cost', { n: String(i + 1) }) })}</button>
        </fieldset>
      ))}
      <button type="button" className="kit-button" data-add-cost onClick={() => append({ kind: 'freight', amount: '', note: '' })}>{t('purchases.shipment.addCost')}</button>
    </fieldset>
  );
}

export function ShipmentForm({ labelledBy, initial, onSubmit }: {
  labelledBy: string; initial: ShipmentValues; onSubmit: (input: ReturnType<typeof toInput>) => Promise<void>;
}) {
  return (
    <Form aria-labelledby={labelledBy} schema={schema} saved={false} messages={{ ...PURCHASE_MESSAGES, version_changed: t('sales.err.stale') }} defaultValues={initial}
      onSubmit={(v) => onSubmit(toInput(v))}>
      <TextField name="reference" label={t('purchases.shipment.reference')} />
      <TextField name="businessDate" label={t('purchases.order.date')} type="date" />
      <Receipts />
      <Costs />
      <TextAreaField name="notes" label={t('purchases.order.notes')} />
      <SubmitButton>{t('purchases.shipment.save')}</SubmitButton>
    </Form>
  );
}
