'use client';
// What the quick bill form adds for hold, then complete (RAD-124 on RAD-115's contracts): the bill's figures as the server would
// make them (a preview, called as the bill changes), the choice to hold the bill for an approval when a check needs one, and the
// walk-in who leaves a balance (a name and mobile, and the address a big bill needs), under sales:counter_credit. Nothing is worked
// out here: the total, the tax, the round-off, what the payments leave and which checks need an approval are the preview's; whether a
// hold may be made, and a buyer's phone matching a customer already, are the server's refusals, worded.
import { dec, formatMoney, isMasked, type Issue, moneyString, stateName } from '@radcore/lib-common';
import { findParties, getParty } from '@radcore/lib-accounts/contract';
import { previewQuickBill } from '@radcore/lib-sales/contract';
import { type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { RadioField, TextField } from '../../../../components/ui/form/fields.tsx';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { ApiError } from '../../../../lib/api-client.ts';
import { useApiList, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { issueWords } from '../issue-words.ts';
import { approvalIssues, blankPayment, holdChoiceState, type newInvoiceSchema, quickBillSchema, type QuickBillInput, type Refusal } from './quick-bill-values.ts';
import { QUICK_BILL_MESSAGES } from './shared.ts';

/** A value that follows another after it has stood still for `ms`: a bill is previewed when the cashier pauses, not on each key. */
export function useDebounced<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setShown(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return shown;
}

/** What a total is a total of: the bill without what never changes it (the payments, who is typed for a balance, save or hold). */
export const billKey = (values: object): string => JSON.stringify({ ...values, payments: undefined, buyer: undefined, mode: undefined, contactPhone: undefined, notes: undefined, agentId: undefined });

/** A payment added while the total was still being worked out takes what is left when it arrives, unless something was typed there.
 * `left` is null until then, and '' when nothing is left. Returns how to say which payment is waiting. */
export function useFillLater(left: string | null): (index: number | null) => void {
  const { getValues, setValue } = useFormContext<QuickBillInput>();
  const waiting = useRef<number | null>(null);
  useEffect(() => {
    const i = waiting.current;
    if (i === null) return;
    const empty = getValues(`payments.${i}.amount`) === '';
    if (empty && left === null) return;
    waiting.current = null;
    if (empty && left) setValue(`payments.${i}.amount`, left);
  });
  return (index) => { waiting.current = index; };
}

/** What the screen shows of the server's preview. `of` is the bill's key the figures were read for. */
export type Figures = { of: string; total: string; paid: string; left: string; issues: readonly string[];
  lines: readonly { itemId: string; gstRate: string; lineTotal: string }[] };

/** The bill's figures from the server's preview (invoices:write, read only): the total, what the payments leave, and the checks that would
 * need an approval. `onFigures` tells the page the total shown, so a save can tell when the figures moved since the cashier looked. */
export function Preview({ onFigures, refusalRef, schema = quickBillSchema }: { onFigures: (figures: Figures | null) => void;
  /** Kept at what the server refused of the bill as last read, for the button that moves on. */
  refusalRef?: RefObject<readonly Issue[]> | undefined;
  schema?: ReturnType<typeof newInvoiceSchema> | typeof quickBillSchema | undefined }) {
  const { control } = useFormContext<QuickBillInput>();
  const values = useWatch({ control });
  // Only a bill that is complete enough to send is previewed; the same checks as the save, the contract's own.
  // (The figures don't need a card's approval code, which a save asks for and a hold leaves to the completion, so the bill is read as a hold;
  // the buyer is not part of the figures.)
  // Only a payment's amount changes what is answered, so one still being filled in counts as soon as it has an amount, and the total
  // stays on screen while the rest is typed.
  const parsed = useMemo(() => {
    const payments = (values.payments ?? []).map((p) => p.amount?.trim() ?? '').filter((a) => moneyString().safeParse(a).success && dec(a).gt(0))
      .map((amount) => ({ ...blankPayment('cash'), amount }));
    return schema.safeParse({ ...values, payments, mode: 'hold', buyer: { name: '', phone: '', addressLine1: '', city: '', pincode: '' } });
  }, [values, schema]);
  const bill = parsed.success ? parsed.data.bill : null;
  const settled = useDebounced(bill === null ? null : JSON.stringify([billKey(values), bill]), 600);
  const [of, input] = settled === null ? ['', null] : (JSON.parse(settled) as [string, NonNullable<typeof bill>]);
  const preview = useApiQuery(previewQuickBill, input as NonNullable<typeof bill>, { enabled: input !== null });
  const data = input === null ? undefined : preview.data;
  // Quick bill's foot already shows these figures, so there the list is read, not shown. New invoice also shows its tax.
  const unseen = schema === quickBillSchema ? 'visually-hidden' : undefined;
  useEffect(() => { onFigures(data === undefined ? null : { of, total: data.total, paid: data.paid, left: data.left, issues: data.issues, lines: data.lines }); }, [data, of, onFigures]);
  // Only while the bill is still the one judged: an answer about an older quantity must not hold the button.
  const refused = data === undefined && settled === JSON.stringify([billKey(values), bill]) && preview.error instanceof ApiError ? preview.error.envelope.issues : null;
  useEffect(() => { if (refusalRef !== undefined) refusalRef.current = refused ?? []; }, [refused, refusalRef]);
  if (input === null) return null;
  // A failed refresh keeps the figures already read; only a bill never read is an error.
  if (data === undefined && preview.error !== null) {
    const said = preview.error instanceof ApiError ? QUICK_BILL_MESSAGES[preview.error.code] ?? preview.error.message : t('sales.quick.preview.err');
    return <p role="alert" className="kit-form-alert">{said}</p>;
  }
  if (data === undefined) return <p aria-busy="true">{t('sales.quick.preview.loading')}</p>;
  return (
    <section aria-labelledby="quick-preview">
      <h2 id="quick-preview" className={unseen}>{t('sales.quick.preview.title')}</h2>
      <dl className={unseen ?? 'admin-facts'}>
        {/* New invoice may tax another state, and either tax gives the same total: it says which. */}
        {schema === quickBillSchema ? null : (
          <>
            <dt>{t('sales.invoice.placeOfSupply')}</dt><dd>{stateName(data.placeOfSupply) ?? data.placeOfSupply}</dd>
            <dt>{t('sales.invoice.cgst')}</dt><dd>{formatMoney(data.cgst)}</dd>
            <dt>{t('sales.invoice.sgst')}</dt><dd>{formatMoney(data.sgst)}</dd>
            <dt>{t('sales.invoice.igst')}</dt><dd>{formatMoney(data.igst)}</dd>
          </>
        )}
        <dt>{t('sales.quick.done.total')}</dt><dd>{formatMoney(data.total)}</dd>
        <dt>{t('sales.quick.done.paid')}</dt><dd>{formatMoney(data.paid)}</dd>
        <dt>{t('sales.quick.done.left')}</dt><dd>{formatMoney(data.left)}</dd>
      </dl>
      {/* The preview answers each check's code, not the item it is about, so one said for two lines is shown once. */}
      {approvalIssues(data.issues).length === 0 ? null : (
        <>
          <p className="kit-field-hint">{t('sales.quick.preview.issues')}</p>
          <ul className="kit-field-hint">
            {[...new Set(approvalIssues(data.issues))].map((c) => {
              const n = data.issues.filter((i) => i === c).length;
              return <li key={c}>{issueWords(c === 'over_limit' && data.noCredit ? 'no_credit' : c)}{n > 1 ? ` ${t('sales.quick.preview.items', { n: String(n) })}` : ''}</li>;
            })}
          </ul>
        </>
      )}
      {data.issues.includes('overpaid') ? <p role="alert" className="kit-form-alert">{t('sales.quick.preview.overpaid', { total: formatMoney(data.total) })}</p> : null}
      {data.issues.includes('walk_in_pays_in_full') ? <p>{issueWords('walk_in_pays_in_full')}</p> : null}
    </section>
  );
}

/** Save now, or hold for an approval and complete it later: drawn when holdChoiceState says (a check needs an approval, a save was refused
 * in a way a hold answers, or the Counter customer is left a balance by someone who may). A refusal makes hold the default; when the
 * choice is not drawn the mode goes back to "save". */
export function HoldChoice({ figures, refused }: { figures: Figures | null; refused: Refusal }) {
  // A bill being read again has no figures for a moment: the choice stands on the last ones, so a chosen hold is not undone (RAD-277).
  const [known, setKnown] = useState(figures);
  if (figures !== null && figures !== known) setKnown(figures);
  const read = known !== null;
  const issues = approvalIssues(known?.issues ?? []).length;
  const { control, setValue } = useFormContext<QuickBillInput>();
  const customer = useWatch({ control, name: 'customer' });
  const mayCredit = useMe().permissions.includes('sales:counter_credit');
  // A balance refused and since paid is no longer a reason to hold.
  const standing = refused === 'walk_in' && known !== null && !dec(known.left).gt(0) ? null : refused;
  const { shown, holdByDefault } = holdChoiceState({ issues, refused: standing, counter: customer === 'counter', mayCredit, leftOver: known !== null && dec(known.left).gt(0) });
  useEffect(() => {
    if (!shown) { if (read) setValue('mode', 'save'); }
    else if (holdByDefault) setValue('mode', 'hold');
  }, [shown, holdByDefault, read, setValue]);
  if (!shown) return null;
  const balanceOnly = issues === 0 && standing === null;
  return (
    <RadioField name="mode" label={t('sales.quick.mode')} hint={t(balanceOnly ? 'sales.quick.mode.hint.balance' : 'sales.quick.mode.hint')} options={[
      { value: 'save', label: t('sales.quick.mode.save') }, { value: 'hold', label: t('sales.quick.mode.hold') },
    ]} />
  );
}

/** The customers a bill's buyer already is, by phone (parties:contact, which the lookup needs): offered in place of making them again.
 * Phones may be shared, so every one is listed, told apart by city and GSTIN, and the cashier chooses. */
export function PhoneMatch({ phone, onUse }: { phone: string; onUse?: () => void }) {
  const { setValue } = useFormContext<QuickBillInput>();
  const may = useMe().permissions.includes('parties:contact');
  const found = useApiList(findParties, { filter: { phone, sellsTo: true, active: true } }, { enabled: may && phone.replaceAll(/\D/g, '').length >= 10 });
  const id = useId();
  if (!may) return null;
  return found.items.map((party) => (
    <p key={party.id}>
      <span id={`${id}-${party.id}`}>{t('sales.quick.buyer.exists', { name: [party.name, isMasked(party.city) ? null : party.city, party.gstin].filter(Boolean).join(', ') })}</span>{' '}
      <button type="button" className="kit-button" aria-describedby={`${id}-${party.id}`}
        onClick={() => { setValue('customer', 'named'); setValue('partyId', party.id); onUse?.(); }}>{t('sales.quick.buyer.use')}</button>
    </p>
  ));
}

/** The walk-in who leaves a balance, on a hold (sales:counter_credit). Without a name and mobile the Counter customer pays in full. */
export function BuyerBox({ onUse }: { onUse: () => void }) {
  const { control } = useFormContext<QuickBillInput>();
  const mode = useWatch({ control, name: 'mode' });
  const customer = useWatch({ control, name: 'customer' });
  const phone = useWatch({ control, name: 'buyer.phone' });
  const may = useMe().permissions.includes('sales:counter_credit');
  if (mode !== 'hold' || customer !== 'counter' || !may) return null;
  return (
    <fieldset>
      <legend>{t('sales.quick.buyer')}</legend>
      <p className="kit-field-hint">{t('sales.quick.buyer.hint')}</p>
      <TextField name="buyer.name" label={t('sales.quick.buyer.name')} autoComplete="off" />
      <TextField name="buyer.phone" label={t('sales.quick.buyer.phone')} inputMode="tel" autoComplete="off" />
      <PhoneMatch phone={phone.trim()} onUse={onUse} />
      <TextField name="buyer.addressLine1" label={t('sales.quick.buyer.address')} autoComplete="off" />
      <TextField name="buyer.city" label={t('sales.quick.buyer.city')} autoComplete="off" />
      <TextField name="buyer.pincode" label={t('sales.quick.buyer.pincode')} inputMode="numeric" autoComplete="off" />
    </fieldset>
  );
}

/** The named customer already chosen (a buyer who exists), by name, so the picker shows them. */
export function usePartyName(partyId: string): { id: string; name: string } | null {
  const party = useApiQuery(getParty, { id: partyId }, { enabled: partyId !== '' }).data;
  return party === undefined ? null : { id: party.id, name: party.name };
}
