'use client';
// The form an invoice is written in (RAD-125 on RAD-113's contract): a customer, a date, notes, and the lines it bills.
// A line bills some of a posted delivery's line, at its order's rate and discount unless one is typed here. Choosing a
// customer offers their deliveries still waiting for an invoice; adding one brings its lines in, each for the quantity
// delivered, to cut down. What may be billed (quantity left, the customer's deliveries only, the date) is the server's to
// say; the form is checked with the contract's own schema.
import { formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { createInvoice, listToInvoice } from '@radcore/lib-sales/contract';
import { useState } from 'react';
import { useFieldArray, useFormContext, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { AddTextButtons } from '../../../../components/ui/record/inline-lines.tsx';
import { TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { ActButton, Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { asWritten } from '../../admin/decimal.ts';
import { customerMasters, useCustomerSearch } from '../../masters-create.tsx';
import { AgentField } from '../agent-field.tsx';
import { agentSent } from '../agent-sent.ts';
import { PickedField } from '../picked-field.tsx';
import { focusSoon, noteRow, rowIssues, rowsAmong, type SavedText, sectionRow, TextRowFieldset } from '../text-rows.tsx';
import { INVOICE_MESSAGES } from './shared.ts';
import { InvoiceDate } from '../invoice-date.tsx';

const shape = createInvoice.input.shape;
const lineShape = shape.lines.element.shape;
/** An empty box means none: the contract takes null, or leaves the field out, not an empty string. */
const emptyIsNull = <T extends z.ZodType<unknown, string | null>>(inner: T) => z.string().trim().transform((s) => (s === '' ? null : s)).pipe(inner);
const emptyIsMissing = <T extends z.ZodType<unknown, string | undefined>>(inner: T) =>
  z.string().trim().transform((s) => (s === '' ? undefined : s)).pipe(inner);

const line = z.object({
  kind: z.literal('line'), deliveryLineId: lineShape.deliveryLineId, itemId: z.string(), label: z.string(), qty: lineShape.qty,
  rate: emptyIsMissing(lineShape.rate), discountPercent: emptyIsMissing(lineShape.discountPercent),
});
// The rows: lines billed, with the sections and notes written among them (RAD-228).
const rows = z.array(z.discriminatedUnion('kind', [line, sectionRow, noteRow])).max(250, t('sales.lines.max'))
  .refine((r) => r.some((x) => x.kind === 'line'), t('sales.invoice.lines.none'))
  .refine((r) => r.filter((x) => x.kind === 'line').length <= 200, t('sales.lines.max'))
  .refine((r) => r.filter((x) => x.kind !== 'line').length <= 50, t('sales.texts.max'));
const invoiceSchema = z.object({
  partyId: z.string().min(1, t('sales.party.pick')).pipe(shape.partyId),
  businessDate: shape.businessDate,
  notes: emptyIsNull(shape.notes),
  agentId: z.string().default(''),
  lines: rows,
});
type Row = z.input<typeof rows>[number];
type LineRow = Extract<Row, { kind: 'line' }>;
/** A saved invoice's lines and texts as the form's rows, each text in its place. */
export const invoiceRows = (lines: readonly Omit<LineRow, 'kind'>[], texts: readonly SavedText[]): Row[] =>
  rowsAmong(lines, texts, (l): Row => ({ kind: 'line', ...l }));
type InvoiceInput = z.input<typeof invoiceSchema>;
type InvoiceValues = z.output<typeof invoiceSchema>;

export const NEW_INVOICE: InvoiceInput = { partyId: '', businessDate: indiaDate(new Date()), notes: '', lines: [] };


/** Brings a delivery's lines in: a choice among the customer's deliveries still waiting, and the button that adds them. */
function AddDelivery({ append }: { append: (lines: InvoiceInput['lines']) => void }) {
  const { control } = useFormContext<InvoiceInput>();
  const partyId = useWatch({ control, name: 'partyId' });
  const [deliveryId, setDeliveryId] = useState('');
  const waiting = useApiList(listToInvoice, { filter: { partyId } }, { enabled: partyId !== '' });
  // The delivery's lines still to invoice come with the list, each with the quantity left and its item.
  const delivery = waiting.items.find((d) => d.id === deliveryId);
  if (partyId === '') return null;
  // A read that failed is not "none waiting".
  if (waiting.items.length === 0 && waiting.error !== null) {
    return (
      <>
        <p role="alert" className="kit-form-alert">{t('sales.invoice.delivery.failed')}</p>
        <button type="button" className="kit-button" onClick={waiting.refetch}>{t('kit.table.retry')}</button>
      </>
    );
  }
  if (waiting.items.length === 0) return <p>{waiting.isPending ? t('loading') : t('sales.invoice.delivery.none.left')}</p>;
  return (
    <div className="kit-field">
      <label htmlFor="invoice-delivery">{t('sales.invoice.delivery')}</label>
      <p className="kit-field-hint">{t('sales.invoice.delivery.hint')}</p>
      <select id="invoice-delivery" value={deliveryId} onChange={(e) => setDeliveryId(e.target.value)}>
        <option value="">{t('sales.invoice.delivery.none')}</option>
        {waiting.items.map((d) => (
          <option key={d.id} value={d.id}>
            {t('sales.invoice.delivery.option', { number: d.number, date: formatDate(d.businessDate), amount: formatMoney(d.toInvoice) })}
          </option>
        ))}
      </select>
      {waiting.hasNextPage ? <button type="button" className="kit-button" onClick={waiting.fetchNextPage}>{t('kit.table.more')}</button> : null}
      <ActButton missing={delivery === undefined ? t('kit.form.pickFirst', { what: t('sales.invoice.delivery') }) : undefined}
        onClick={() => {
          if (delivery === undefined) return;
          append(delivery.lines.map((l) => ({
            kind: 'line' as const, deliveryLineId: l.id, itemId: l.itemId, label: `${l.name} (${l.sku})`, qty: asWritten(l.qtyToInvoice), rate: '', discountPercent: '',
          })));
          setDeliveryId('');
        }}>{t('sales.invoice.delivery.add')}</ActButton>
    </div>
  );
}

// One useFieldArray for the lines, shared with the delivery chooser: a second one on the same name wouldn't see the first's.
function Lines() {
  const { control } = useFormContext<InvoiceInput>();
  const { fields, append, remove, move } = useFieldArray({ control, name: 'lines' });
  const rows = useWatch({ control, name: 'lines' });
  const removeAt = (i: number) => { remove(i); focusSoon(fields.length < 2 ? '[data-add]' : `[data-row="${Math.min(i, fields.length - 2)}"]`); };
  // A row's number counts those of its own kind before it.
  const numberOf = (i: number) => String(rows.slice(0, i + 1).filter((r) => r.kind === rows[i]?.kind).length);
  return (
    <>
      <AddDelivery append={append} />
      {fields.map((f, i) => (f.kind !== 'line'
        ? <TextRowFieldset key={f.id} name="lines" i={i} kind={f.kind} n={numberOf(i)} count={fields.length} move={move} removeAt={removeAt} />
        : (
        <fieldset key={f.id} data-row={i} tabIndex={-1}>
          <legend>{t('sales.line', { n: numberOf(i) })}: {f.label}</legend>
          <TextField name={`lines.${i}.qty`} label={t('sales.invoice.line.qty')} inputMode="decimal" autoComplete="off" />
          <TextField name={`lines.${i}.rate`} label={t('sales.invoice.line.rate')} hint={t('sales.invoice.line.rate.hint')}
            inputMode="decimal" autoComplete="off" />
          <TextField name={`lines.${i}.discountPercent`} label={t('sales.invoice.line.discount')}
            hint={t('sales.invoice.line.discount.hint')} inputMode="decimal" autoComplete="off" />
          <button type="button" className="kit-button" onClick={() => removeAt(i)}>{t('sales.line.remove', { n: numberOf(i) })}</button>
        </fieldset>
        )))}
      <div className="kit-actions">
        <AddTextButtons onSection={() => append({ kind: 'section', text: '' })} onNote={() => append({ kind: 'note', text: '' })} />
      </div>
      {fields.length === 0 ? <p>{t('sales.invoice.lines.none')}</p> : <p>{t('sales.invoice.lines.rate.note')}</p>}
    </>
  );
}

/** The form. `initial` is what it starts from, and `party` the customer already chosen (an edit). */
export function InvoiceForm({ labelledBy, initial, party, agent, submit, onSubmit }: {
  labelledBy: string; initial: InvoiceInput; party?: { id: string; name: string }; agent?: { id: string; name: string } | null; submit: string;
  onSubmit: (values: { partyId: string; businessDate: string; notes: string | null; agentId?: string | null;
    lines: { deliveryLineId: string; qty: string; rate?: string; discountPercent?: string }[]; texts: SavedText[] }) => Promise<unknown>;
}) {
  return (
    <Form aria-labelledby={labelledBy} schema={invoiceSchema} saved={false} messages={INVOICE_MESSAGES} defaultValues={initial}
      mapIssues={(issues, v) => rowIssues(issues, v.lines)}
      onSubmit={(v: InvoiceValues) => {
        const lines: { deliveryLineId: string; qty: string; rate?: string; discountPercent?: string }[] = [];
        const texts: SavedText[] = [];
        for (const r of v.lines) {
          // Only what the contract takes: the form also holds each line's item, to name it.
          if (r.kind === 'line') {
            lines.push({ deliveryLineId: r.deliveryLineId, qty: r.qty, ...(r.rate === undefined ? {} : { rate: r.rate }),
              ...(r.discountPercent === undefined ? {} : { discountPercent: r.discountPercent }) });
          } else texts.push({ afterLine: lines.length, kind: r.kind, text: r.text });
        }
        return onSubmit({ partyId: v.partyId, businessDate: v.businessDate, notes: v.notes, ...agentSent(v.agentId, agent === undefined), lines, texts });
      }}>
      <PickedField name="partyId" label={t('sales.party')} hint={t('sales.party.hint')} initial={party ?? null}
        useSearch={useCustomerSearch} optionLabel={(p) => p.name} masters={customerMasters} />
      <InvoiceDate label={t('sales.date')} />
      <AgentField named={agent ?? null} asOrder={agent === undefined} />
      <TextAreaField name="notes" label={t('sales.invoice.notes')} />
      <Lines />
      <SubmitButton>{submit}</SubmitButton>
    </Form>
  );
}
