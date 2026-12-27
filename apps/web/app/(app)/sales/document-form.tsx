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
import { AddTextButtons, InlineLines } from '../../../components/ui/record/inline-lines.tsx';
import { Form, SubmitButton } from '../../../components/ui/form/form.tsx';
import { useApiQuery, useApiSearch } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';
import { customerMasters, itemMasters } from '../masters-create.tsx';
import { PickedField } from './picked-field.tsx';
import { focusSoon, noteRow, rowIssues, rowsAmong, type SavedText, sectionRow, TextRowFieldset } from './text-rows.tsx';
import { SALES_MESSAGES } from './shared.tsx';

const shape = createQuote.input.shape;
const lineShape = shape.lines.element.shape;
/** An empty box means none: the contract takes null, not an empty string. */
const emptyIsNull = <T extends z.ZodType<unknown, string | null>>(inner: T) => z.string().trim().transform((s) => (s === '' ? null : s)).pipe(inner);

const item = z.object({
  kind: z.literal('item'),
  itemId: z.string().min(1, t('sales.line.pick')).pipe(lineShape.itemId),
  qty: lineShape.qty, rate: lineShape.rate, discountPercent: lineShape.discountPercent,
});
const rows = z.array(z.discriminatedUnion('kind', [item, sectionRow, noteRow])).max(250, t('sales.lines.max'))
  .refine((r) => r.some((x) => x.kind === 'item'), t('sales.lines.min'))
  .refine((r) => r.filter((x) => x.kind === 'item').length <= 200, t('sales.lines.max'))
  .refine((r) => r.filter((x) => x.kind !== 'item').length <= 50, t('sales.texts.max'));
type Row = z.input<typeof rows>[number];

/** The rows as the contract takes them: the item lines, and each section or note after the item line it follows. */
function split<T extends { lines: z.output<typeof rows> }>({ lines: all, ...rest }: T) {
  const lines: Omit<z.output<typeof item>, 'kind'>[] = [];
  const texts: SavedText[] = [];
  for (const r of all) {
    if (r.kind === 'item') lines.push({ itemId: r.itemId, qty: r.qty, rate: r.rate, discountPercent: r.discountPercent });
    else texts.push({ afterLine: lines.length, kind: r.kind, text: r.text });
  }
  return { ...rest, lines, texts };
}
/** A saved document's lines and texts as the form's rows, each text in its place. */
export function rowsOf(lines: readonly { itemId: string; qty: string; rate: string; discountPercent: string }[],
  texts: readonly SavedText[]): Row[] {
  return rowsAmong(lines, texts, (l): Row => ({ kind: 'item', ...l }));
}

const base = {
  partyId: z.string().min(1, t('sales.party.pick')).pipe(shape.partyId),
  businessDate: shape.businessDate,
  validUntil: emptyIsNull(shape.validUntil),
  notes: emptyIsNull(shape.notes),
  lines: rows,
};
/** A document as the form writes it; an order leaves out `validUntil` when it sends. */
const documentSchema = z.object(base).transform(split);
export type DocumentValues = z.output<typeof documentSchema>;
export type DocumentInput = z.input<typeof documentSchema>;

/** A quotation from a lead: the customer may be left to the server, which finds or makes them in Masters (RAD-229). */
const leadShape = quoteLead.input.shape;
const leftOut = <T extends z.ZodType<unknown, string | undefined>>(inner: T) => z.string().trim().transform((s) => (s === '' ? undefined : s)).pipe(inner);
const leadQuoteSchema = z.object({
  ...base, partyId: leftOut(leadShape.partyId), name: leftOut(leadShape.name),
  gstin: z.string().trim().toUpperCase().transform((s) => (s === '' ? undefined : s)).pipe(leadShape.gstin),
  stateCode: leftOut(leadShape.stateCode),
}).transform(split);
export type LeadQuoteValues = z.output<typeof leadQuoteSchema>;
const STATES = [{ value: '', label: t('sales.lead.state.ours') }, ...Object.entries(GST_STATES)
  .sort(([, a], [, b]) => a.localeCompare(b)).map(([value, label]) => ({ value, label }))];

const blankLine = { kind: 'item' as const, itemId: '', qty: '1', rate: '', discountPercent: '0' };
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
  const { fields, append, remove, move } = useFieldArray({ control, name: 'lines' });
  const rows = useWatch({ control, name: 'lines' });
  const items = rows.filter((r): r is Extract<Row, { kind: 'item' }> => r.kind === 'item');
  // A row's number counts those of its own kind before it: "Line 2" is the second item line, whatever sits between.
  // After a removal focus goes to the row that took its place, or the one before when it was the last.
  const removeAt = (i: number) => { remove(i); focusSoon(fields.length < 2 ? '[data-add]' : `[data-row="${Math.min(i, fields.length - 2)}"]`); };
  const numberOf = (i: number) => String(rows.slice(0, i + 1).filter((r) => r.kind === rows[i]?.kind).length);
  return (
    <InlineLines lines={items} actions={(
      <>
        {fields.length < 250 ? <button type="button" className="kit-button" onClick={() => append(blankLine)}>{t('sales.line.add')}</button> : null}
        <AddTextButtons onSection={() => append({ kind: 'section', text: '' })} onNote={() => append({ kind: 'note', text: '' })} />
      </>
    )}>
      {fields.map((f, i) => {
        const kind = rows[i]?.kind ?? 'item';
        const n = numberOf(i);
        if (kind !== 'item') {
          return (
            <TextRowFieldset key={f.id} name="lines" i={i} kind={kind} n={n} count={fields.length} move={move} removeAt={removeAt} />
          );
        }
        return (
          <fieldset key={f.id} data-row={i} tabIndex={-1}>
            <legend>{t('sales.line', { n })}</legend>
            <ItemBox index={i} />
            <TextField name={`lines.${i}.qty`} label={t('sales.line.qty')} inputMode="decimal" autoComplete="off" />
            <TextField name={`lines.${i}.rate`} label={t('sales.line.rate')} inputMode="decimal" autoComplete="off" />
            <TextField name={`lines.${i}.discountPercent`} label={t('sales.line.discount')} inputMode="decimal" autoComplete="off" />
            {items.length > 1 ? (
              <button type="button" className="kit-button" onClick={() => removeAt(i)}>{t('sales.line.remove', { n })}</button>
            ) : null}
          </fieldset>
        );
      })}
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
      mapIssues={(issues, v) => rowIssues(issues, v.lines)} onSubmit={onSubmit}>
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
    <Form aria-labelledby={labelledBy} schema={leadQuoteSchema} saved={false} messages={messages} mapIssues={(issues, v) => rowIssues(issues, v.lines)}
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
