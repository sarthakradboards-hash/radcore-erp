'use client';
// The form a purchase order is written in (RAD-143 on RAD-136's contracts): a supplier, a date, when it's expected,
// notes and its lines, one item each with a quantity and a rate before GST. It's checked with the contract's own
// schema, so it refuses what the server would; limits, tax and what's been received are the server's to judge. A placed
// PO keeps its supplier and date (fixed_once_placed): they show as text, and are sent as they were.
import { findParties, getParty } from '@radcore/lib-accounts/contract';
import { dec, formatDate, indiaDate } from '@radcore/lib-common';
import { createPurchaseOrder } from '@radcore/lib-purchasing/contract';
import { getItem, listItems } from '@radcore/lib-stock/contract';
import { useEffect, useRef } from 'react';
import { useFieldArray, useFormContext, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { AddTextButtons, InlineLines, LineAmount, RemoveLine } from '../../../../components/ui/record/inline-lines.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { useApiQuery, useApiSearch } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { itemMasters, supplierMasters } from '../../masters-create.tsx';
import { PickedField } from '../../sales/picked-field.tsx';
import { focusSoon, noteRow, rowIssues, rowsAmong, type SavedText, sectionRow, TextRowFieldset } from '../../sales/text-rows.tsx';
import { PURCHASE_MESSAGES } from '../shared.tsx';

const shape = createPurchaseOrder.input.shape;
const lineShape = shape.lines.element.shape;
/** An empty box means none: the contract takes null, not an empty string. */
const emptyIsNull = <T extends z.ZodType<unknown, string | null>>(inner: T) => z.string().trim().transform((s) => (s === '' ? null : s)).pipe(inner);

const item = z.object({ kind: z.literal('item'), itemId: z.string().min(1, t('purchases.line.pick')).pipe(lineShape.itemId), qty: lineShape.qty, rate: lineShape.rate });
// The rows: item lines, with the sections and notes written among them (RAD-228).
const rows = z.array(z.discriminatedUnion('kind', [item, sectionRow, noteRow])).max(250, t('purchases.lines.max'))
  .refine((r) => r.some((x) => x.kind === 'item'), t('purchases.lines.min'))
  .refine((r) => r.filter((x) => x.kind === 'item').length <= 200, t('purchases.lines.max'))
  .refine((r) => r.filter((x) => x.kind !== 'item').length <= 50, t('sales.texts.max'));
type Row = z.input<typeof rows>[number];
/** The rows as the contract takes them: the item lines, and each section or note after the item line it follows. */
function split<T extends { lines: z.output<typeof rows> }>({ lines: all, ...rest }: T) {
  const lines: { itemId: string; qty: string; rate: string }[] = [];
  const texts: SavedText[] = [];
  for (const r of all) {
    if (r.kind === 'item') lines.push({ itemId: r.itemId, qty: r.qty, rate: r.rate });
    else texts.push({ afterLine: lines.length, kind: r.kind, text: r.text });
  }
  return { ...rest, lines, texts };
}
/** A saved PO's lines and texts as the form's rows, each text in its place. */
export const poRows = (lines: readonly { itemId: string; qty: string; rate: string }[], texts: readonly SavedText[]): Row[] =>
  rowsAmong(lines, texts, (l): Row => ({ kind: 'item', ...l }));

const poSchema = z.object({
  supplierId: z.string().min(1, t('purchases.order.supplier.pick')).pipe(shape.supplierId),
  businessDate: shape.businessDate,
  expectedBy: emptyIsNull(shape.expectedBy),
  notes: emptyIsNull(shape.notes),
  currency: emptyIsNull(shape.currency.unwrap()),
  fxRate: emptyIsNull(shape.fxRate.unwrap()),
  lines: rows,
}).refine((o) => o.expectedBy === null || o.expectedBy >= o.businessDate, {
  path: ['expectedBy'], error: t('purchases.order.expectedBy.bad'),
}).transform(split);
export type PoValues = z.output<typeof poSchema>;
export type PoInput = z.input<typeof poSchema>;

const blankLine = { kind: 'item' as const, itemId: '', qty: '1', rate: '' };
/** What a new PO starts from: today, one empty line. */
export const NEW_PO: PoInput = { supplierId: '', businessDate: indiaDate(new Date()), expectedBy: '', notes: '', currency: '', fxRate: '', lines: [blankLine] };

// The parties a purchase may name (BUYS_FROM_KINDS), switched on.
const useSuppliers = (query: string) => useApiSearch(findParties, query, { params: { filter: { buysFrom: true, active: true } } });
const useItems = (query: string) => useApiSearch(listItems, query, { params: { filter: { active: true } } });

/** One line's item box. It names the item the line's own value holds, so it stays right when a line before it is removed. */
function ItemBox({ index }: { index: number }) {
  const { control } = useFormContext<PoInput>();
  const itemId = useWatch({ control, name: `lines.${index}.itemId` });
  const item = useApiQuery(getItem, { id: itemId }, { enabled: itemId !== '' }).data ?? null;
  return (
    <PickedField name={`lines.${index}.itemId`} label={t('purchases.line.item')} hint={t('purchases.line.item.hint')} placeholder={t('purchases.line.item.hint')} initial={item}
      useSearch={useItems} optionLabel={(i) => i.name} optionDetail={(i) => i.sku} masters={itemMasters} />
  );
}

/** An overseas supplier's currency and its rate (D-001): boxes only for one, started from the currency on its page. */
function Currency() {
  const { control, getValues, setValue } = useFormContext<PoInput>();
  const id = useWatch({ control, name: 'supplierId' });
  const party = useApiQuery(getParty, { id }, { enabled: id !== '' }).data;
  // The supplier the boxes and line rates are for: a saved order keeps its own until another is picked.
  const from = useRef(getValues('supplierId'));
  // The currency shown before a pick whose supplier isn't read yet; null otherwise.
  const had = useRef<string | null>(null);
  useEffect(() => {
    if (party === undefined || party.id !== id) {
      // Nothing of the old currency is saved with the new supplier while its details are on their way.
      if (id !== from.current) {
        had.current ??= getValues('currency');
        setValue('currency', '');
        setValue('fxRate', '');
      }
      return;
    }
    const was = had.current ?? getValues('currency');
    const picked = party.id !== from.current || had.current !== null;
    had.current = null;
    // Unticked as overseas since the order was saved: nothing of its currency stays.
    if (!picked && (party.overseas || was === '')) return;
    const now = party.overseas ? party.currency ?? '' : '';
    // Rates typed for another currency mustn't be read in the new one. The first pick keeps what was typed.
    if (from.current !== '' && now !== was) getValues('lines').forEach((row, i) => { if (row.kind === 'item') setValue(`lines.${i}.rate`, ''); });
    from.current = party.id;
    setValue('currency', now);
    setValue('fxRate', '');
  }, [party, id, getValues, setValue]);
  return party?.overseas !== true ? null : (
    <>
      <TextField name="currency" label={t('purchases.order.currency')} hint={t('purchases.order.currency.hint')} autoComplete="off" />
      <TextField name="fxRate" label={t('purchases.order.fxRate')} hint={t('purchases.order.fxRate.hint')} inputMode="decimal" autoComplete="off" />
    </>
  );
}

/** Why the order can't be saved yet: until the picked supplier is read, its currency isn't known, and rates typed in
 * another would be saved as rupees. */
export const stillReading = (supplierId: string, party: { id: string } | undefined): string | undefined =>
  (supplierId === '' || party?.id === supplierId ? undefined : t('purchases.order.supplier.reading'));

function Save({ label }: { label: string }) {
  const id = useWatch<PoInput, 'supplierId'>({ name: 'supplierId' });
  const party = useApiQuery(getParty, { id }, { enabled: id !== '' }).data;
  return <SubmitButton missing={stillReading(id, party)}>{label}</SubmitButton>;
}

/** A row's amount is shown in rupees, so a rate in another currency is turned into them; with no whole rate yet, no amount. */
function inRupees(row: Row | undefined, currency: string, fxRate: string): Row | undefined {
  if (row?.kind !== 'item' || currency === '') return row;
  const decimal = /^\d+(\.\d+)?$/;
  return { ...row, rate: decimal.test(fxRate) && decimal.test(row.rate) ? dec(row.rate).times(dec(fxRate)).toFixed(6) : '' };
}

function Lines() {
  const { control } = useFormContext<PoInput>();
  const { fields, append, remove, move } = useFieldArray({ control, name: 'lines' });
  const rows = useWatch({ control, name: 'lines' });
  const fxRate = useWatch({ control, name: 'fxRate' });
  const currency = useWatch({ control, name: 'currency' });
  const items = rows.filter((r) => r.kind === 'item');
  // A row's number counts those of its own kind before it. After a removal focus goes to the row that took its place.
  const removeAt = (i: number) => { remove(i); focusSoon(fields.length < 2 ? '[data-add]' : `.record-lines [data-row="${Math.min(i, fields.length - 2)}"]`); };
  const numberOf = (i: number) => String(rows.slice(0, i + 1).filter((r) => r.kind === rows[i]?.kind).length);
  return (
    <InlineLines lines={items.map((r) => inRupees(r, currency, fxRate) as typeof r)} heads={[t('purchases.line.item'), t('purchases.line.qty'), t('purchases.line.rate')]} note={t('purchases.order.rate.note')} actions={(
      <>
        {fields.length < 250 ? <button type="button" className="kit-button" onClick={() => append(blankLine)}>{t('purchases.line.add')}</button> : null}
        <AddTextButtons onSection={() => append({ kind: 'section', text: '' })} onNote={() => append({ kind: 'note', text: '' })} />
      </>
    )}>
      {/* The row's own kind: the watched rows are a draw behind a new one, and a section drawn first as an item line lost the cursor. */}
      {fields.map((f, i) => f.kind !== 'item' ? (
        <TextRowFieldset key={f.id} name="lines" i={i} kind={f.kind} n={numberOf(i)} count={fields.length}
          move={move} removeAt={removeAt} />
      ) : (
        <fieldset key={f.id} className="record-line" data-cols="2" data-row={i} tabIndex={-1}>
          <legend>{t('purchases.line', { n: numberOf(i) })}</legend>
          <ItemBox index={i} />
          <TextField name={`lines.${i}.qty`} label={t('purchases.line.qty')} inputMode="decimal" autoComplete="off" />
          <TextField name={`lines.${i}.rate`} label={t('purchases.line.rate')} inputMode="decimal" autoComplete="off" />
          {/* The watched row can still be the one that was here before a move or a removal: no amount for that draw. */}
          <LineAmount line={rows[i]?.kind === 'item' ? inRupees(rows[i], currency, fxRate) as (typeof items)[number] : undefined} />
          {items.length > 1 ? (
            <RemoveLine label={t('purchases.line.remove', { n: numberOf(i) })} onClick={() => removeAt(i)} />
          ) : null}
        </fieldset>
      ))}
    </InlineLines>
  );
}

/** The form. `supplier` is the one already chosen (an edit). `placed`: the supplier and date are fixed, shown as text. */
export function PoForm({ labelledBy, initial, supplier, placed = false, submit, onSubmit }: {
  labelledBy: string; initial: PoInput; supplier?: { id: string; name: string }; placed?: boolean;
  submit: string; onSubmit: (values: PoValues) => Promise<unknown>;
}) {
  return (
    <Form aria-labelledby={labelledBy} schema={poSchema} saved={false} messages={PURCHASE_MESSAGES} defaultValues={initial} mapIssues={(issues, v) => rowIssues(issues, v.lines)}
      onSubmit={onSubmit}>
      {placed ? (
        <>
          <p>{t('purchases.order.fixedOnce')}</p>
          <dl className="admin-facts">
            <dt>{t('purchases.order.supplier')}</dt><dd>{supplier?.name}</dd>
            <dt>{t('purchases.order.date')}</dt><dd>{formatDate(initial.businessDate)}</dd>
            {initial.currency === '' ? null : <><dt>{t('purchases.order.currency')}</dt><dd>{t('purchases.order.rateOf', { currency: initial.currency, rate: initial.fxRate })}</dd></>}
          </dl>
        </>
      ) : (
        <>
          <PickedField name="supplierId" label={t('purchases.order.supplier')} hint={t('purchases.order.supplier.hint')} initial={supplier ?? null}
            useSearch={useSuppliers} optionLabel={(p) => p.name} masters={supplierMasters} />
          <TextField name="businessDate" label={t('purchases.order.date')} type="date" />
          <Currency />
        </>
      )}
      <TextField name="expectedBy" label={t('purchases.order.expectedBy')} hint={t('purchases.order.expectedBy.hint')} type="date" />
      <TextAreaField name="notes" label={t('purchases.order.notes')} />
      <Lines />
      {placed ? <SubmitButton>{submit}</SubmitButton> : <Save label={submit} />}
    </Form>
  );
}
