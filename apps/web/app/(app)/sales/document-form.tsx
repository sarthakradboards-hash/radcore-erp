'use client';
// The form a quote or an order is written in (RAD-125): a customer, a date, notes and its lines, one item each with a
// quantity, a rate before GST and a discount. A quote also takes the date it's valid until. The form is checked with the
// contract's own schema, so it refuses what the server would; credit, price and status are the server's to judge.
import { listParties } from '@radcore/lib-accounts/contract';
import { GST_STATES, indiaDate } from '@radcore/lib-common';
import { createQuote, quoteLead } from '@radcore/lib-sales/contract';
import { getItem, listItems } from '@radcore/lib-stock/contract';
import { useFieldArray, useFormContext, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { SelectField, TextAreaField, TextField } from '../../../components/ui/form/fields.tsx';
import { InlineLines } from '../../../components/ui/record/inline-lines.tsx';
import { Form, SubmitButton } from '../../../components/ui/form/form.tsx';
import { useApiQuery, useApiSearch } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';
import { customerMasters, itemMasters } from '../masters-create.tsx';
import { PickedField } from './picked-field.tsx';
import { SALES_MESSAGES } from './shared.tsx';

const shape = createQuote.input.shape;
const lineShape = shape.lines.element.shape;
/** An empty box means none: the contract takes null, not an empty string. */
const emptyIsNull = <T extends z.ZodType<unknown, string | null>>(inner: T) => z.string().trim().transform((s) => (s === '' ? null : s)).pipe(inner);

const line = z.object({
  itemId: z.string().min(1, t('sales.line.pick')).pipe(lineShape.itemId),
  qty: lineShape.qty, rate: lineShape.rate, discountPercent: lineShape.discountPercent,
});
/** A document as the form writes it; an order leaves out `validUntil` when it sends. */
const documentSchema = z.object({
  partyId: z.string().min(1, t('sales.party.pick')).pipe(shape.partyId),
  businessDate: shape.businessDate,
  validUntil: emptyIsNull(shape.validUntil),
  notes: emptyIsNull(shape.notes),
  lines: z.array(line).min(1, t('sales.lines.min')).max(200, t('sales.lines.max')),
});
export type DocumentValues = z.output<typeof documentSchema>;
export type DocumentInput = z.input<typeof documentSchema>;

/** A quotation from a lead: the customer may be left to the server, which finds or makes them in Masters (RAD-229). */
const leadShape = quoteLead.input.shape;
const leftOut = <T extends z.ZodType<unknown, string | undefined>>(inner: T) => z.string().trim().transform((s) => (s === '' ? undefined : s)).pipe(inner);
const leadQuoteSchema = documentSchema.extend({
  partyId: leftOut(leadShape.partyId), name: leftOut(leadShape.name),
  gstin: z.string().trim().toUpperCase().transform((s) => (s === '' ? undefined : s)).pipe(leadShape.gstin),
  stateCode: leftOut(leadShape.stateCode),
});
export type LeadQuoteValues = z.output<typeof leadQuoteSchema>;
const STATES = [{ value: '', label: t('sales.lead.state.ours') }, ...Object.entries(GST_STATES)
  .sort(([, a], [, b]) => a.localeCompare(b)).map(([value, label]) => ({ value, label }))];

const blankLine = { itemId: '', qty: '1', rate: '', discountPercent: '0' };
/** What a new document starts from: today, one empty line. */
export const NEW_DOCUMENT: DocumentInput = { partyId: '', businessDate: indiaDate(new Date()), validUntil: '', notes: '', lines: [blankLine] };

const useParties = (query: string) => useApiSearch(listParties, query, { params: { filter: { sellsTo: true, active: true } } });
const useItems = (query: string) => useApiSearch(listItems, query, { params: { filter: { active: true } } });

/** One line's item box. It names the item the line's own value holds, so it stays right when a line before it is removed. */
function ItemBox({ index }: { index: number }) {
  const { control } = useFormContext<DocumentInput>();
  const itemId = useWatch({ control, name: `lines.${index}.itemId` });
  const item = useApiQuery(getItem, { id: itemId }, { enabled: itemId !== '' }).data ?? null;
  return (
    <PickedField name={`lines.${index}.itemId`} label={t('sales.line.item')} hint={t('sales.line.item.hint')} initial={item}
      useSearch={useItems} optionLabel={(i) => i.name} optionDetail={(i) => i.sku} masters={itemMasters} />
  );
}

function Lines() {
  const { control } = useFormContext<DocumentInput>();
  const { fields, append, remove } = useFieldArray({ control, name: 'lines' });
  const lines = useWatch({ control, name: 'lines' });
  return (
    <InlineLines lines={lines}>
      {fields.map((f, i) => (
        <fieldset key={f.id}>
          <legend>{t('sales.line', { n: String(i + 1) })}</legend>
          <ItemBox index={i} />
          <TextField name={`lines.${i}.qty`} label={t('sales.line.qty')} inputMode="decimal" autoComplete="off" />
          <TextField name={`lines.${i}.rate`} label={t('sales.line.rate')} inputMode="decimal" autoComplete="off" />
          <TextField name={`lines.${i}.discountPercent`} label={t('sales.line.discount')} inputMode="decimal" autoComplete="off" />
          {fields.length > 1 ? (
            <button type="button" className="kit-button" onClick={() => remove(i)}>{t('sales.line.remove', { n: String(i + 1) })}</button>
          ) : null}
        </fieldset>
      ))}
      <button type="button" className="kit-button" onClick={() => append(blankLine)}>{t('sales.line.add')}</button>
    </InlineLines>
  );
}

/** The form. `initial` is what it starts from; `party` is the customer already chosen (an edit). `quote` adds the valid-until
 * date. */
export function DocumentForm({ labelledBy, initial, party, quote, submit, onSubmit }: {
  labelledBy: string; initial: DocumentInput; party?: { id: string; name: string }; quote: boolean;
  submit: string; onSubmit: (values: DocumentValues) => Promise<unknown>;
}) {
  return (
    <Form aria-labelledby={labelledBy} schema={documentSchema} saved={false} messages={SALES_MESSAGES} defaultValues={initial}
      onSubmit={onSubmit}>
      <PickedField name="partyId" label={t('sales.party')} hint={t('sales.party.hint')} initial={party ?? null}
        useSearch={useParties} optionLabel={(p) => p.name} masters={customerMasters} />
      <TextField name="businessDate" label={t('sales.date')} type="date" />
      {quote ? <TextField name="validUntil" label={t('sales.quote.validUntil')} type="date" /> : null}
      <TextAreaField name="notes" label={t('sales.notes')} />
      <Lines />
      <p>{t('sales.rate.note')}</p>
      <SubmitButton>{submit}</SubmitButton>
    </Form>
  );
}

/** The same form for a lead's quotation. */
export function LeadQuoteForm({ labelledBy, leadName, messages, onSubmit }: {
  labelledBy: string; leadName: string; messages: Partial<Record<string, string>>; onSubmit: (values: LeadQuoteValues) => Promise<unknown>;
}) {
  return (
    <Form aria-labelledby={labelledBy} schema={leadQuoteSchema} saved={false} messages={messages}
      defaultValues={{ ...NEW_DOCUMENT, name: leadName, gstin: '', stateCode: '' }} onSubmit={onSubmit}>
      <PickedField name="partyId" label={t('sales.lead.party')} hint={t('sales.lead.party.hint')} initial={null}
        useSearch={useParties} optionLabel={(p) => p.name} masters={customerMasters} />
      <TextField name="name" label={t('sales.lead.name')} autoComplete="off" />
      <TextField name="gstin" label={t('sales.lead.gstin')} autoComplete="off" />
      <SelectField name="stateCode" label={t('sales.lead.state')} options={STATES} />
      <TextField name="businessDate" label={t('sales.date')} type="date" />
      <TextField name="validUntil" label={t('sales.quote.validUntil')} type="date" />
      <TextAreaField name="notes" label={t('sales.notes')} />
      <Lines />
      <p>{t('sales.rate.note')}</p>
      <SubmitButton>{t('sales.quote.save')}</SubmitButton>
    </Form>
  );
}
