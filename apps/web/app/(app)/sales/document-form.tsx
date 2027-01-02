'use client';
// The form a quote or an order is written in (RAD-125): a customer, a date, notes and its lines, one item each with a
// quantity, a rate before GST and a discount. A quote also takes the date it's valid until. The form is checked with the
// contract's own schema, so it refuses what the server would; credit, price and status are the server's to judge.
import { dec, formatDate, formatMoney, GST_STATES, indiaDate } from '@radcore/lib-common';
import { createQuote, getB2cLimit, getSalePrice, quoteLead } from '@radcore/lib-sales/contract';
import { getItem, listItems } from '@radcore/lib-stock/contract';
import { useEffect, useRef } from 'react';
import { useFieldArray, useFormContext, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { SelectField, TextAreaField, TextField } from '../../../components/ui/form/fields.tsx';
import { AddTextButtons, InlineLines, LineAmount, RemoveLine } from '../../../components/ui/record/inline-lines.tsx';
import { Form, SubmitButton } from '../../../components/ui/form/form.tsx';
import { useApiQuery, useApiSearch } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';
import { asPrice } from '../admin/decimal.ts';
import { customerMasters, itemMasters, useCustomerSearch } from '../masters-create.tsx';
import { AgentField } from './agent-field.tsx';
import { PickedField } from './picked-field.tsx';
import { rateFor } from './quick-bill/quick-bill-values.ts';
import { boxesOf, type SavedShip, type ShipBoxes, shipBoxes, shipChange, ShipFields } from './ship-to.tsx';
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
  shipTo: shipBoxes.optional(),
};
/** A document as the form writes it; an order leaves out `validUntil` when it sends. */
const documentSchema = z.object({ ...base, agentId: z.string().default('') }).transform(split);
export type DocumentValues = z.output<typeof documentSchema>;
export type DocumentInput = z.input<typeof documentSchema>;

/** A quotation from a lead: the customer may be left to the server, which finds or makes them in Masters (RAD-229). */
const leadShape = quoteLead.input.shape;
const leftOut = <T extends z.ZodType<unknown, string | undefined>>(inner: T) => z.string().trim().transform((s) => (s === '' ? undefined : s)).pipe(inner);
const leadQuoteSchema = z.object({
  ...base, partyId: leftOut(leadShape.partyId), name: leftOut(leadShape.name),
  gstin: z.string().trim().toUpperCase().transform((s) => (s === '' ? undefined : s)).pipe(leadShape.gstin),
  stateCode: leftOut(leadShape.stateCode),
  addressLine1: leftOut(leadShape.addressLine1), city: leftOut(leadShape.city), pincode: leftOut(leadShape.pincode),
}).transform(split);
type LeadQuoteInput = z.input<typeof leadQuoteSchema>;
export type LeadQuoteValues = z.output<typeof leadQuoteSchema>;
const STATES = [{ value: '', label: t('sales.lead.state.ours') }, ...Object.entries(GST_STATES)
  .sort(([, a], [, b]) => a.localeCompare(b)).map(([value, label]) => ({ value, label }))];

const blankLine = { kind: 'item' as const, itemId: '', qty: '1', rate: '', discountPercent: '0' };
/** What a new document starts from: today, one empty line. */
export const NEW_DOCUMENT: DocumentInput = { partyId: '', businessDate: indiaDate(new Date()), validUntil: '', notes: '', lines: [blankLine] };

const useItems = (query: string) => useApiSearch(listItems, query, { params: { filter: { active: true } } });

/** One line's item box. It names the item the line's own value holds, so it stays right when a line before it is removed. */
function ItemBox({ index }: { index: number }) {
  const { control } = useFormContext<DocumentInput>();
  const itemId = useWatch({ control, name: `lines.${index}.itemId` });
  const item = useApiQuery(getItem, { id: itemId }, { enabled: itemId !== '' }).data ?? null;
  return (
    <PickedField name={`lines.${index}.itemId`} label={t('sales.line.item')} hint={t('sales.line.item.hint')} placeholder={t('sales.line.item.hint')} initial={item}
      useSearch={useItems} optionLabel={(i) => i.name} optionDetail={(i) => i.sku} masters={itemMasters} />
  );
}

/** A line's rate, filled from the item's list price for this customer and day (prices:read), as on Quick bill: a rate someone
 * typed is never touched on the same item, and without that permission never at all. A list rate that includes GST isn't put in the box, which takes the rate before GST. */
function RateBox({ index }: { index: number }) {
  const { control, getValues, setValue, getFieldState } = useFormContext<DocumentInput>();
  const [itemId, partyId, on, typed] = useWatch({ control, name: [`lines.${index}.itemId`, 'partyId', 'businessDate', `lines.${index}.rate`] });
  const mayPrice = useMe().permissions.includes('prices:read');
  const price = useApiQuery(getSalePrice, { itemId, ...(partyId.trim() === '' ? {} : { partyId }), on },
    { enabled: mayPrice && itemId !== '' && /^\d{4}-\d{2}-\d{2}$/.test(on) }).data;
  const listRate = price?.rate != null && price.taxInclusive === false ? asPrice(price.rate) : null;
  const filled = useRef<string | null>(null);
  const item = useRef(itemId);
  useEffect(() => {
    if (!mayPrice) return;
    // Another item in place of the line's own starts from an empty box; the first one chosen keeps what was typed.
    const changed = item.current !== '' && item.current !== itemId;
    item.current = itemId;
    const current = getValues(`lines.${index}.rate`);
    const next = rateFor(changed, current, filled.current, listRate);
    filled.current = next.filled;
    // A rate filled in after a refused save clears the box's message at once.
    if (next.rate !== current) setValue(`lines.${index}.rate`, next.rate, { shouldValidate: getFieldState(`lines.${index}.rate`).error !== undefined });
  }, [mayPrice, itemId, listRate, index, getValues, setValue, getFieldState]);
  // Why the box is empty, and only while it is.
  const hint = price === undefined || typed !== '' ? undefined : price.rate === null ? t('sales.line.rate.none')
    : price.taxInclusive === true ? t('sales.quick.line.rate.inclusive') : undefined;
  // A line hides its boxes' hints; this note is to be read by all.
  return (
    <div className="record-noted">
      <TextField name={`lines.${index}.rate`} label={t('sales.line.rate')} {...(hint === undefined ? {} : { hint })} inputMode="decimal" autoComplete="off" />
    </div>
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
    <InlineLines lines={items} heads={[t('sales.line.item'), t('sales.line.qty'), t('sales.line.rate'), t('sales.line.discount')]} note={t('sales.rate.note')} actions={(
      <>
        {fields.length < 250 ? <button type="button" className="kit-button" onClick={() => append(blankLine)}>{t('sales.line.add')}</button> : null}
        <AddTextButtons onSection={() => append({ kind: 'section', text: '' })} onNote={() => append({ kind: 'note', text: '' })} />
      </>
    )}>
      {fields.map((f, i) => {
        // The row's own kind: the watched rows are a draw behind a new one, and a section drawn first as an item line lost the cursor.
        const kind = f.kind;
        const n = numberOf(i);
        if (kind !== 'item') {
          return (
            <TextRowFieldset key={f.id} name="lines" i={i} kind={kind} n={n} count={fields.length} move={move} removeAt={removeAt} />
          );
        }
        return (
          <fieldset key={f.id} className="record-line" data-cols="3" data-row={i} tabIndex={-1}>
            <legend>{t('sales.line', { n })}</legend>
            <ItemBox index={i} />
            <TextField name={`lines.${i}.qty`} label={t('sales.line.qty')} inputMode="decimal" autoComplete="off" />
            <RateBox index={i} />
            <TextField name={`lines.${i}.discountPercent`} label={t('sales.line.discount')} inputMode="decimal" autoComplete="off" />
            {/* The watched row can still be the one that was here before a move or a removal: no amount for that draw. */}
            <LineAmount line={rows[i]?.kind === 'item' ? rows[i] : undefined} />
            {items.length > 1 ? (
              <RemoveLine label={t('sales.line.remove', { n })} onClick={() => removeAt(i)} />
            ) : null}
          </fieldset>
        );
      })}
    </InlineLines>
  );
}

/** The form. `initial` is what it starts from; `party` is the customer already chosen (an edit). `quote` adds the valid-until
 * date; an order says where its goods go instead (`shipTo`, its own on an edit), and sends it only when it was changed.
 * `fixed`: a confirmed order's customer and date are said, not asked (RAD-278, D-102). */
export function DocumentForm({ labelledBy, initial, party, agent, quote, shipTo, fixed = false, messages, submit, onSubmit }: {
  labelledBy: string; initial: DocumentInput; party?: { id: string; name: string }; agent?: { id: string; name: string } | null; quote: boolean; shipTo?: SavedShip; fixed?: boolean;
  messages?: Partial<Record<string, string>>;
  submit: string; onSubmit: (values: Omit<DocumentValues, 'shipTo' | 'agentId'> & { shipTo?: ShipBoxes | null; agentId?: string | null }) => Promise<unknown>;
}) {
  const saved = party === undefined ? undefined : { partyId: party.id, shipTo: shipTo ?? null };
  const filled = useRef(boxesOf(saved?.shipTo ?? null));
  return (
    <Form aria-labelledby={labelledBy} schema={documentSchema} saved={false} messages={{ ...SALES_MESSAGES, ...messages }}
      defaultValues={quote ? initial : { ...initial, shipTo: boxesOf(saved?.shipTo ?? null) }}
      mapIssues={(issues, v) => rowIssues(issues, v.lines)}
      // A quotation names no agent; an order's empty box means none.
      onSubmit={({ shipTo: boxes, agentId, ...v }) => onSubmit({ ...v, ...(quote ? {} : { agentId: agentId === '' ? null : agentId }),
        ...(boxes === undefined ? {} : shipChange(boxes, filled.current)) })}>
      {fixed ? <p>{t('sales.order.fixed', { party: party?.name ?? '', date: formatDate(initial.businessDate) })}</p> : <>
        <PickedField name="partyId" label={t('sales.party')} hint={t('sales.party.hint')} initial={party ?? null}
          useSearch={useCustomerSearch} optionLabel={(p) => p.name} masters={customerMasters} />
        <TextField name="businessDate" label={t('sales.date')} type="date" />
      </>}
      {quote ? <TextField name="validUntil" label={t('sales.quote.validUntil')} type="date" /> : null}
      {quote ? null : <ShipFields saved={saved} filledRef={filled} />}
      {quote ? null : <AgentField named={agent ?? null} />}
      <TextAreaField name="notes" label={t('sales.notes')} />
      <Lines />
      <SubmitButton>{submit}</SubmitButton>
    </Form>
  );
}

const NUMBER = /^\d+(\.\d+)?$/;
/** What the lines come to before GST, discount taken: a floor under the quote's total, so a quote at or above the limit by this
 * measure surely needs the buyer's address. Between this and the limit the server judges it, GST included (buyer_details_required). */
const beforeGst = (rows: readonly Row[]) => rows.reduce((sum, r) => (r.kind === 'item' && [r.qty, r.rate, r.discountPercent].every((x) => NUMBER.test(x))
  ? sum.plus(dec(r.qty).times(r.rate).times(dec('100').minus(r.discountPercent)).div(100)) : sum), dec('0'));

/** A new customer's address, city and PIN code (Rule 46): needed once the total with GST reaches sales.b2c_details_limit. The page has
 * the total before GST only and doesn't guess the tax: at the limit by that measure it says needed, and below it says when they are
 * needed, so the server's refusal (buyer_details_required) lands on these boxes with everything typed kept. */
export type AddressAsk = 'needed' | 'maybe' | 'below';
/** What the page tells a new customer's address: needed once the lines reach the limit before GST (a floor under either basis);
 * under it, with the limit on the invoice value the server may still ask, GST included ('maybe'); with it on the taxable value
 * the lines before GST are that value, so it is never needed below the limit ('below'). */
export function addressAsk(basis: 'invoice_value' | 'taxable_value', limit: string, before: ReturnType<typeof dec>): AddressAsk {
  if (before.gte(limit)) return 'needed';
  return basis === 'taxable_value' ? 'below' : 'maybe';
}

function NewCustomerAddress() {
  const { control } = useFormContext<LeadQuoteInput>();
  const [lines, partyId, gstin] = useWatch({ control, name: ['lines', 'partyId', 'gstin'] });
  const read = useApiQuery(getB2cLimit, {}).data;
  const limit = read?.limit;
  const ask = read === undefined || partyId.trim() !== '' || gstin.trim() !== '' ? 'maybe' : addressAsk(read.basis, read.limit, beforeGst(lines));
  const needed = read !== undefined && ask === 'needed';
  const asked = needed ? 'needed' : 'maybe';
  const taxable = read?.basis === 'taxable_value';
  const hint = ask === 'needed' ? (taxable ? 'sales.lead.address.needed.taxable' : 'sales.lead.address.needed')
    : ask === 'below' ? 'sales.lead.address.below.taxable' : 'sales.lead.address.maybe';
  return (
    <fieldset>
      <legend>{t('sales.lead.address')}</legend>
      <p role="status">{limit === undefined ? t('sales.lead.address.unknown') : t(hint, { limit: formatMoney(limit) })}</p>
      <TextField name="addressLine1" label={t(`sales.lead.address.line.${asked}`)} autoComplete="off" aria-required={needed} />
      <TextField name="city" label={t(`sales.lead.address.city.${asked}`)} autoComplete="off" aria-required={needed} />
      <TextField name="pincode" label={t(`sales.lead.address.pincode.${asked}`)} inputMode="numeric" autoComplete="off" aria-required={needed} />
    </fieldset>
  );
}

/** The same form for a lead's quotation. */
export function LeadQuoteForm({ labelledBy, leadName, messages, onSubmit }: {
  labelledBy: string; leadName: string; messages: Partial<Record<string, string>>; onSubmit: (values: LeadQuoteValues) => Promise<unknown>;
}) {
  return (
    <Form aria-labelledby={labelledBy} schema={leadQuoteSchema} saved={false} messages={messages} mapIssues={(issues, v) => rowIssues(issues, v.lines)}
      defaultValues={{ ...NEW_DOCUMENT, name: leadName, gstin: '', stateCode: '', addressLine1: '', city: '', pincode: '' }} onSubmit={onSubmit}>
      <PickedField name="partyId" label={t('sales.lead.party')} hint={t('sales.lead.party.hint')} initial={null}
        useSearch={useCustomerSearch} optionLabel={(p) => p.name} masters={customerMasters} />
      <TextField name="name" label={t('sales.lead.name')} autoComplete="off" />
      <TextField name="gstin" label={t('sales.lead.gstin')} autoComplete="off" />
      <SelectField name="stateCode" label={t('sales.lead.state')} options={STATES} />
      <NewCustomerAddress />
      <TextField name="businessDate" label={t('sales.date')} type="date" />
      <TextField name="validUntil" label={t('sales.quote.validUntil')} type="date" />
      <TextAreaField name="notes" label={t('sales.notes')} />
      <Lines />
      <SubmitButton>{t('sales.quote.save')}</SubmitButton>
    </Form>
  );
}
