'use client';
// The form a credit note is written in (RAD-125 on RAD-114's contract): a posted invoice, a date, why, and either the taxable value
// to credit on each of its lines (value only) or the goods that come back (a quantity, the batches and, for a serialised item, the
// serials, to a place), and optionally a counter refund paid from a cash or bank account as the note posts. The batches and units
// on offer are the invoice line's own: the batches its goods left in and its units still out, each with the batch it left in, so
// ticking a serial fills its batch. The GST, the round-off and whether the credit is late are worked out by the server when it is
// posted. Never past what is left of the invoice: the server refuses (`exceeds_invoice`, `exceeds_credit`), and the form is
// checked with the contract's own schema.
import { formatMoney } from '@radcore/lib-common';
import { getDelivery, getInvoice, listInvoices } from '@radcore/lib-sales/contract';
import { getItem, listItems } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useController, useFieldArray, useFormContext, useWatch } from 'react-hook-form';
import { RadioField, SelectField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { ActButton, Form, SubmitButton, useBoxError } from '../../../../components/ui/form/form.tsx';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { useApiQuery, useApiSearch } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ReturnPlaceField, usePlaces } from '../deliveries/shared.tsx';
import { DocPicker, PickedField } from '../picked-field.tsx';
import { useMoneyAccounts } from '../money-accounts.ts';
import { Conditions } from '../delivery-returns/conditions.tsx';
import { saidOf } from '../delivery-returns/condition-values.ts';
import { CREDIT_MESSAGES, OPENING_CREDIT_MESSAGES } from './shared.tsx';
import { asQuantity } from '../../admin/decimal.ts';
import { batchKey, creditLines, creditSchema, lineIssues, openingCreditSchema, type CreditInput, type CreditLineInput, type CreditValues } from './credit-values.ts';

const usePostedInvoices = (query: string) => useApiSearch(listInvoices, query, { params: { filter: { status: 'posted' } } });
type InvoiceRow = ReturnType<typeof usePostedInvoices>['items'][number];

/** Brings an invoice's lines in: a choice among the posted invoices, and the button that adds its lines. */
function AddInvoice({ append }: { append: (lines: CreditLineInput[]) => void }) {
  const { setValue } = useFormContext<CreditInput>();
  // "No lines yet" lands here. It is filed under `lines.root` once lines have been removed.
  const lines = useBoxError('lines');
  const root = useBoxError('lines.root');
  const box = lines.error === null ? root : lines;
  const [picked, setPicked] = useState<InvoiceRow | null>(null);
  const read = useApiQuery(getInvoice, { id: picked?.id ?? '' }, { enabled: picked !== null });
  const invoice = read.data;
  return (
    <div className="kit-field">
      <DocPicker label={t('sales.credit.form.invoice')} hint={t('sales.credit.form.invoice.hint')} value={picked} onChange={setPicked} invalid={box.message}
        useSearch={usePostedInvoices} optionLabel={(i) => t('sales.credit.form.invoice.option', { number: i.number ?? '', party: i.partyName, total: formatMoney(i.total) })} />
      <ActButton missing={picked === null ? t('kit.form.pickFirst', { what: t('sales.credit.form.invoice') }) : undefined} read={{ picked: picked?.id ?? '', query: read }}
        onClick={() => {
          if (invoice === undefined) return;
          setValue('invoiceId', invoice.id);
          append(creditLines(invoice));
          setPicked(null);
        }}>{t('sales.credit.form.invoice.add')}</ActButton>
    </div>
  );
}

/** Names the invoice the credit note is against once its lines are in. */
function AgainstInvoice({ id }: { id: string }) {
  const invoice = useApiQuery(getInvoice, { id }).data;
  return invoice === undefined ? null : <p>{t('sales.credit.form.against', { number: invoice.number ?? '', party: invoice.partyName })}</p>;
}

/** One line's goods back: a quantity box, how many go back into each batch it left in, and for a serialised item its units still out,
 * ticked: the quantity and the batches follow what is ticked, since each unit says which batch it left in. */
function GoodsBack({ index, invoiceId, invoiceLineId }: { index: number; invoiceId: string; invoiceLineId: string }) {
  const { getValues, setValue } = useFormContext<CreditInput>();
  const { field } = useController<CreditInput, `lines.${number}.serials`>({ name: `lines.${index}.serials` });
  const { invalid, error } = useBoxError(`lines.${index}.serials`);
  const invoice = useApiQuery(getInvoice, { id: invoiceId }, { enabled: invoiceId !== '' }).data;
  const goods = invoice?.lines.find((l) => l.id === invoiceLineId)?.goods;
  if (goods === undefined) return <p>{t('loading')}</p>;
  const picked: readonly string[] = field.value;
  const batchNo = (id: string | null) => goods.batches.find((b) => b.batchId === id)?.batchNo ?? null;
  const labelOf = (id: string | null) => {
    const no = batchNo(id);
    return id === null || no === null ? t('sales.credit.form.batch.unknown') : t('sales.credit.form.batch.no', { no });
  };
  const toggle = (serialNo: string) => {
    const next = picked.includes(serialNo) ? picked.filter((s) => s !== serialNo) : [...picked, serialNo];
    field.onChange(next);
    setValue(`lines.${index}.conditions`, saidOf(next, getValues(`lines.${index}.conditions`)));
    // Each picked unit goes back into the batch it left in: the batches are the count of units in each.
    const counts = new Map<string, number>();
    for (const u of goods.units.filter((x) => next.includes(x.serialNo))) counts.set(batchKey(u.batchId), (counts.get(batchKey(u.batchId)) ?? 0) + 1);
    for (const b of goods.batches) setValue(`lines.${index}.pick.${batchKey(b.batchId)}`, String(counts.get(batchKey(b.batchId)) ?? ''));
    setValue(`lines.${index}.qty`, next.length === 0 ? '' : String(next.length));
  };
  return (
    <>
      <TextField name={`lines.${index}.qty`} label={t('sales.credit.form.line.qty')} inputMode="decimal" autoComplete="off" />
      {goods.units.length === 0 ? null : (
        <fieldset>
          <legend>{t('sales.credit.form.serials')}</legend>
          <p className="kit-field-hint">{t('sales.credit.form.serials.hint')}</p>
          <ul className="admin-checklist">
            {goods.units.map((u) => (
              <li key={u.serialNo}>
                <label className="admin-grant">
                  <input type="checkbox" {...invalid} checked={picked.includes(u.serialNo)} onChange={() => toggle(u.serialNo)} />
                  <span>{u.serialNo}, {labelOf(u.batchId)}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      {error}
      <Conditions name={`lines.${index}.conditions`} />
      <fieldset>
        <legend>{t('sales.credit.form.batches')}</legend>
        <p className="kit-field-hint">{t('sales.credit.form.batches.hint')}</p>
        {goods.batches.map((b) => (
          <TextField key={batchKey(b.batchId)} name={`lines.${index}.pick.${batchKey(b.batchId)}`} inputMode="decimal" autoComplete="off"
            label={t('sales.credit.form.batch', { batch: labelOf(b.batchId), left: asQuantity(b.qty) })} />
        ))}
      </fieldset>
    </>
  );
}

// One useFieldArray for the lines, shared with the invoice chooser: a second one on the same name wouldn't see the first's.
function Lines() {
  const { control } = useFormContext<CreditInput>();
  const { fields, append, remove } = useFieldArray({ control, name: 'lines' });
  const invoiceId = useWatch({ control, name: 'invoiceId' });
  const kind = useWatch({ control, name: 'kind' });
  return (
    <>
      {/* A credit note credits one invoice: once its lines are in, another's can't be added until they are removed. */}
      {invoiceId !== '' && fields.length > 0 ? null : <AddInvoice append={append} />}
      {invoiceId !== '' && fields.length > 0 ? <AgainstInvoice id={invoiceId} /> : null}
      {fields.length === 0 ? <p>{t('sales.credit.form.lines.none')}</p>
        : kind === '' ? null : <p>{t(kind === 'goods' ? 'sales.credit.form.lines.hint.goods' : 'sales.credit.form.lines.hint')}</p>}
      {fields.map((f, i) => (
        <fieldset key={f.id}>
          <legend>{t('sales.line', { n: String(i + 1) })}: {f.label}</legend>
          {kind === '' ? null : kind === 'goods' ? <GoodsBack index={i} invoiceId={invoiceId} invoiceLineId={f.invoiceLineId} /> : (
            <TextField name={`lines.${i}.taxable`} label={t('sales.credit.form.line.taxable')} inputMode="decimal" autoComplete="off"
              hint={f.invoiced === '' ? undefined : t('sales.credit.form.line.invoiced', { amount: formatMoney(f.invoiced) })} />
          )}
          <button type="button" className="kit-button" onClick={() => remove(i)}>{t('sales.credit.form.remove', { n: String(i + 1) })}</button>
        </fieldset>
      ))}
    </>
  );
}

const useItems = (query: string) => useApiSearch(listItems, query, { params: { filter: { active: true } } });

/** The item a line of an opening invoice is credited as: Vyapar's lines name none, and GSTR-1 needs its HSN and unit. */
function ItemBox({ index }: { index: number }) {
  const { control } = useFormContext<CreditInput>();
  const itemId = useWatch({ control, name: `lines.${index}.itemId` });
  const item = useApiQuery(getItem, { id: itemId }, { enabled: itemId !== '' }).data ?? null;
  return (
    <PickedField name={`lines.${index}.itemId`} label={t('sales.line.item')} hint={t('sales.credit.opening.item.hint')} initial={item}
      useSearch={useItems} optionLabel={(i) => i.name} optionDetail={(i) => i.sku} />
  );
}

/** An opening invoice's lines with something left: each takes an item and a value, and the empty ones are left out. */
function OpeningLines({ against }: { against: string }) {
  const fields = useWatch<CreditInput, 'lines'>({ name: 'lines' });
  return (
    <>
      <p>{against}</p>
      <p>{t('sales.credit.opening.lines.hint')}</p>
      {fields.map((f, i) => (
        <fieldset key={f.invoiceLineId}>
          <legend>{t('sales.line', { n: String(i + 1) })}: {f.label}</legend>
          <ItemBox index={i} />
          <TextField name={`lines.${i}.taxable`} label={t('sales.credit.form.line.taxable')} inputMode="decimal" autoComplete="off" />
        </fieldset>
      ))}
    </>
  );
}

/** Goods from before the move don't come back on the note (RAD-166). */
function GoodsByAdjustment() {
  const mayCount = useMe().permissions.includes('stock:count');
  return (
    <p>{t('sales.credit.opening.goods')}{mayCount ? <> <Link href="/stock/adjustments/new">{t('sales.credit.opening.goods.link')}</Link></> : null}</p>
  );
}

/** Where goods come back to: shown for goods back only. It starts where they left from.
 * shortcut: only for an invoice of one delivery; with several, the person chooses. */
function PlaceField() {
  const { control } = useFormContext<CreditInput>();
  const [kind, invoiceId] = useWatch({ control, name: ['kind', 'invoiceId'] });
  const invoice = useApiQuery(getInvoice, { id: invoiceId }, { enabled: kind === 'goods' && invoiceId !== '' }).data;
  const only = invoice?.deliveries.length === 1 ? invoice.deliveries[0]!.id : '';
  const left = useApiQuery(getDelivery, { id: only }, { enabled: only !== '' }).data?.locationId;
  return kind === 'goods'
    ? <ReturnPlaceField current="" usual={left} label={t('sales.credit.form.place')} placeholder={t('sales.credit.form.place.none')} />
    : null;
}

/** Suggests the whole invoice as the refund once an account is named, and takes it back if the account is cleared. */
function SuggestRefund({ amount }: { amount: string }) {
  const { control, getValues, setValue } = useFormContext<CreditInput>();
  const account = useWatch({ control, name: 'refund.accountId' });
  useEffect(() => {
    const now = getValues('refund.amount');
    if (account !== '' && now === '') setValue('refund.amount', amount, { shouldDirty: true });
    // shouldDirty, or an emptied box still counts as typed and Cancel asks about leaving.
    else if (account === '' && now === amount) setValue('refund.amount', '', { shouldDirty: true });
  }, [account, amount, getValues, setValue]);
  return null;
}

/** The form. `against` names an opening invoice from Vyapar, whose note is by value only. */
export function CreditNoteForm({ labelledBy, initial, against, refund = '', cancel, submit, onSubmit }: {
  labelledBy: string; initial: CreditInput; against?: string | undefined; /** Suggested once an account is named. */ refund?: string;
  cancel?: string | undefined; submit: string; onSubmit: (values: CreditValues) => Promise<unknown>;
}) {
  const opening = against !== undefined;
  const accounts = useMoneyAccounts();
  const places = usePlaces('');
  if (!places.settled) return <p>{t('loading')}</p>;
  return (
    <Form<CreditInput, CreditValues> aria-labelledby={labelledBy} schema={opening ? openingCreditSchema : creditSchema} saved={false}
      messages={opening ? OPENING_CREDIT_MESSAGES : CREDIT_MESSAGES} mapIssues={lineIssues} defaultValues={initial} onSubmit={onSubmit}>
      {opening ? <GoodsByAdjustment /> : (
        <>
          <RadioField name="kind" label={t('sales.credit.form.kind')} options={[
            { value: 'value', label: t('sales.credit.kind.value') }, { value: 'goods', label: t('sales.credit.kind.goods') },
          ]} />
          <PlaceField />
        </>
      )}
      <TextField name="businessDate" label={t('sales.date')} type="date" />
      <TextAreaField name="reason" label={t('sales.credit.form.reason')} />
      {opening ? <OpeningLines against={against} /> : <Lines />}
      {accounts === 'hidden' ? <p>{t('sales.credit.form.refund.hidden')}</p> : null}
      {accounts === null || accounts === 'hidden' || accounts.length === 0 ? null : (
        <fieldset>
          <legend>{t('sales.credit.form.refund')}</legend>
          <p className="kit-field-hint">{t(refund === '' ? 'sales.credit.form.refund.hint' : 'sales.credit.form.refund.hint.fills')}</p>
          <TextField name="refund.amount" label={t('sales.credit.form.refund.amount')} inputMode="decimal" autoComplete="off" />
          <SelectField name="refund.accountId" label={t('sales.credit.form.refund.account')} placeholder={t('sales.credit.form.refund.account.none')} options={accounts} />
          {refund === '' ? null : <SuggestRefund amount={refund} />}
        </fieldset>
      )}
      <SubmitButton cancel={cancel}>{submit}</SubmitButton>
    </Form>
  );
}
