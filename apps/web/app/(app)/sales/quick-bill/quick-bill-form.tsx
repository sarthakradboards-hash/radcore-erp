'use client';
// The counter's quick bill form (RAD-124 on RAD-115's contract, RAD-227's screen): the products as tiles with the running ticket beside
// them (quantity, rate, discount, and the batches and serials the goods come from), then payment: the customer, optional until
// here, and the payments, split as the customer pays: cash, UPI or a bank transfer (both into an account, with a reference), or a card
// by its approval code alone. What the bill totals, the tax, whether it needs an approval, the day's cash limit and what is left unpaid
// are the server's to work out and refuse; this form only fills the contract in and words what comes back.
import { dec, formatMoney, indiaDate, type Issue, moneyString, quantityString, roundMoney, sum } from '@radcore/lib-common';
import { getPartyStatement, listMoneyAccounts } from '@radcore/lib-accounts/contract';
import { getSalePrice } from '@radcore/lib-sales/contract';
import { getItem, getOnHand } from '@radcore/lib-stock/contract';
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import { useFieldArray, useFormContext, useWatch } from 'react-hook-form';
import { SelectField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { ActButton, Form, SaveBar, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { asPrice, asWritten } from '../../admin/decimal.ts';
import { usePlaces } from '../deliveries/shared.tsx';
import { batchKey, StockPick } from '../deliveries/stock-pick.tsx';
import { customerMasters, useCustomerSearch } from '../../masters-create.tsx';
import { PickedField } from '../picked-field.tsx';
import {
  blankLine, blankPayment, PAYMENT_METHODS, quickBillSchema, rateFor, type QuickBillInput, type QuickBillValues, type Refusal,
} from './quick-bill-values.ts';
import { keepClearOfBar, removeThen } from './quick-bill-focus.ts';
import { billKey, useFillLater, BuyerBox, type Figures, HoldChoice, PhoneMatch, Preview, usePartyName } from './quick-bill-extras.tsx';
import { Tiles, type Tile } from './quick-bill-tiles.tsx';
import { QUICK_BILL_MESSAGES } from './shared.ts';
import './quick-bill.css';


/** What the named customer owes today, from To collect's statement (receivables:read); a person without that key sees nothing of it.
 * What a customer may owe is the server's to judge when the bill is saved. */
export function Balance({ partyId }: { partyId: string }) {
  const may = useMe().permissions.includes('receivables:read');
  const today = indiaDate(new Date());
  const owed = useApiQuery(getPartyStatement, { id: partyId, from: today, to: today }, { enabled: may && partyId !== '' }).data?.toCollect;
  if (!may || owed === undefined) return null;
  if (dec(owed.outstanding).lt(0)) return <p>{t('sales.quick.balance.credit', { amount: formatMoney(dec(owed.outstanding).neg().toString()) })}</p>;
  if (!dec(owed.outstanding).gt(0)) return <p>{t('sales.quick.balance.none')}</p>;
  return (
    <p>
      {t('sales.quick.balance.owes', { outstanding: formatMoney(owed.outstanding) })}
      {dec(owed.overdue).gt(0) ? ` ${t('sales.quick.balance.overdue', { overdue: formatMoney(owed.overdue) })}` : ''}
    </p>
  );
}

/** The customer, asked first so each line's rate is theirs from the start, and optional: the Counter (walk-in) customer unless one is named. Found by name or GSTIN, or by mobile number
 * (parties:contact), or created into Masters from the box. `customer` follows whether a party is chosen. */
function CustomerBox() {
  const { control, setValue } = useFormContext<QuickBillInput>();
  const partyId = useWatch({ control, name: 'partyId' });
  const phone = useWatch({ control, name: 'contactPhone' });
  const chosen = usePartyName(partyId);
  const mayContact = useMe().permissions.includes('parties:contact');
  useEffect(() => { setValue('customer', partyId === '' ? 'counter' : 'named'); }, [partyId, setValue]);
  return (
    <fieldset>
      {/* Said, not shown: each box names itself, and the line under them says who is billed. */}
      <legend className="visually-hidden">{t('sales.quick.customer')}</legend>
      <p className="visually-hidden">{t('sales.quick.customer.hint')}</p>
      <div className="bill-two">
      <PickedField name="partyId" label={t('sales.quick.party')} hint={t('sales.quick.party.hint')} initial={chosen} useSearch={useCustomerSearch}
        optionLabel={(p) => p.name} masters={customerMasters} />
      {mayContact ? (
          <div className="kit-field">
            <label htmlFor="quick-phone">{t('sales.quick.customer.phone')}</label>
            <input id="quick-phone" type="tel" inputMode="tel" value={phone} onChange={(e) => setValue('contactPhone', e.target.value)} autoComplete="off"
              onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />
          </div>
      ) : null}
      </div>
      {mayContact ? <PhoneMatch phone={phone.trim()} /> : null}
      {partyId === '' ? <p className="kit-field-hint">{t('sales.quick.customer.walkin')}</p> : (
        <>
          <Balance partyId={partyId} />
          <button type="button" className="kit-button" onClick={() => setValue('partyId', '')}>{t('sales.quick.customer.clear')}</button>
        </>
      )}
    </fieldset>
  );
}

/** One ticket line: its item's name, quantity, rate and discount, remove, and where it comes from. */
function TicketLine({ index, figures, onRemove, onSplit }: { index: number; figures: Figures | null; onRemove: (from: Element) => void; onSplit: () => void }) {
  const { control, setValue, getValues } = useFormContext<QuickBillInput>();
  const itemId = useWatch({ control, name: `lines.${index}.itemId` });
  const qty = useWatch({ control, name: `lines.${index}.qty` });
  const customer = useWatch({ control, name: 'customer' });
  const partyId = useWatch({ control, name: 'partyId' });
  const on = useWatch({ control, name: 'businessDate' });
  const locationId = useWatch({ control, name: 'locationId' });
  const mayPrice = useMe().permissions.includes('prices:read');
  // The rate comes from the item's price list for this customer and day (prices:read); a person without that key types the rate. A list
  // rate that includes GST isn't put in the box, which takes the rate before GST. The box remembers what it filled in: when the list
  // rate changes (another customer or day) that is replaced, but a rate someone typed is never touched.
  const price = useApiQuery(getSalePrice, { itemId, ...(customer === 'named' && partyId !== '' ? { partyId } : {}), on },
    { enabled: mayPrice && /^\d{4}-\d{2}-\d{2}$/.test(on) }).data;
  const listRate = price?.rate != null && price.taxInclusive === false ? asPrice(price.rate) : null;
  useEffect(() => {
    const next = rateFor(false, getValues(`lines.${index}.rate`), getValues(`lines.${index}.filled`) ?? null, listRate);
    setValue(`lines.${index}.filled`, next.filled);
    if (next.rate !== getValues(`lines.${index}.rate`)) setValue(`lines.${index}.rate`, next.rate);
  }, [listRate, index, getValues, setValue]);
  const item = useApiQuery(getItem, { id: itemId }).data;
  // Goods of one batch (or none) and no serials come from that batch whatever the quantity, so the cashier is not asked; a tracked item or
  // several batches show the stock to choose from. The same read as StockPick's, so it is made once.
  const stock = useApiQuery(getOnHand, { itemId, locationId, limit: 200 }, { enabled: locationId !== '' });
  const only = stock.data !== undefined && stock.data.units === null && stock.data.batches.length <= 1;
  const batch = batchKey(stock.data?.batches[0]?.batchId ?? null);
  useEffect(() => {
    if (only) setValue(`lines.${index}.pick`, quantityString().safeParse(qty.trim()).success ? { [batch]: qty.trim() } : {});
  }, [only, batch, qty, index, setValue]);
  // With no picker to say it, this line says what is here and by how much it is over (D-061); posting is what refuses.
  const here = only && stock.data.stocked ? stock.data.position : null;
  const short = here !== null && stock.data?.mayGoNegative === false && quantityString().safeParse(qty.trim()).success ? dec(qty.trim()).minus(here) : null;
  // The preview's lines are the ticket's, in order; one of another item is an older preview, so it shows nothing.
  const priced = figures?.lines[index];
  return (
    <fieldset className="bill-line">
      <legend>{item?.name ?? t('loading')}</legend>
      <button type="button" className="bill-x" aria-label={t('sales.quick.line.remove', { name: item?.name ?? String(index + 1) })} onClick={(e) => onRemove(e.currentTarget)}>×</button>
      <div className="bill-mini">
        <TextField name={`lines.${index}.qty`} label={t('sales.quick.line.qty')} inputMode="decimal" autoComplete="off" />
        <TextField name={`lines.${index}.rate`} label={t('sales.quick.line.rate')} inputMode="decimal" autoComplete="off" />
        <TextField name={`lines.${index}.discountPercent`} label={t('sales.quick.line.discount')} inputMode="decimal" autoComplete="off" />
      </div>
      {priced === undefined || priced.itemId !== itemId ? null : (
        <p className="bill-amount"><span>{t('sales.quick.line.gst', { rate: asWritten(priced.gstRate) })}</span><strong>{formatMoney(priced.lineTotal)}</strong></p>
      )}
      {price?.taxInclusive === true ? <p className="kit-field-hint">{t('sales.quick.line.rate.inclusive')}</p> : null}
      {here === null ? null : <p className="kit-field-hint">{t('sales.delivery.form.onHand', { n: asWritten(here) })}</p>}
      {short?.gt(0) === true ? <p role="status" className="auth-notice">{t('sales.delivery.form.short', { n: asWritten(short.toString()) })}</p> : null}
      {only ? null : <div className="bill-pick"><StockPick index={index} itemId={itemId} onSplit={onSplit} /></div>}
    </fieldset>
  );
}

/** The tiles and the running ticket beside them (below them on a phone). A tile adds its item; one already on the ticket gets one more. */
export function Counter({ figures, before, children, foot, below }: { figures: Figures | null; before: ReactNode; children: ReactNode; foot: ReactNode; below?: ReactNode }) {
  const { control, getValues, setValue } = useFormContext<QuickBillInput>();
  const { fields, append, remove } = useFieldArray({ control, name: 'lines' });
  const lines = useWatch({ control, name: 'lines' });
  // How many of each item are on the ticket, for its tile.
  const picked = new Map<string, string>();
  for (const l of lines) if (quantityString().safeParse(l.qty.trim()).success) picked.set(l.itemId, sum([picked.get(l.itemId) ?? '0', l.qty.trim()]).toString());
  const add = (item: Tile) => {
    const at = getValues('lines').findIndex((l) => l.itemId === item.id);
    if (at === -1) append({ ...blankLine, itemId: item.id }, { shouldFocus: false }); // focus stays where the scanner types
    else if (item.serialised) later(t('sales.quick.line.serialised', { name: item.name }));
    else {
      const qty = getValues(`lines.${at}.qty`).trim();
      setValue(`lines.${at}.qty`, quantityString().safeParse(qty).success ? dec(qty).plus(1).toString() : '1');
    }
  };
  return (
    <div className="bill" ref={keepClearOfBar}>
      <div className="bill-main">
        <div className="bill-card bill-top">{before}</div>
        <div className="bill-card"><Tiles onPick={add} picked={picked} /></div>
      </div>
      <section className="bill-card bill-side" aria-labelledby="quick-ticket">
        <h2 id="quick-ticket">{t('sales.quick.ticket')}</h2>
        <div className="bill-body">
          {fields.length === 0 ? <p>{t('sales.quick.line.none')}</p> : null}
          {fields.map((f, i) => (
            <TicketLine key={f.id} index={i} figures={figures} onRemove={(from) => removeThen(from, () => remove(i), [`.bill-line:nth-of-type(${i + 1}) input`, '#quick-search'])}
              onSplit={() => { const here = getValues(`lines.${i}`); append({ ...blankLine, itemId: here.itemId, rate: here.rate, discountPercent: here.discountPercent }); }} />
          ))}
          {children}
        </div>
        {foot}
      </section>
      {below}
    </div>
  );
}

/** A ticket line as the payment step shows it: read only. */
function SoldLine({ index, figures }: { index: number; figures: Figures | null }) {
  const { control } = useFormContext<QuickBillInput>();
  const line = useWatch({ control, name: `lines.${index}` });
  const name = useApiQuery(getItem, { id: line.itemId }).data?.name ?? t('loading');
  const priced = figures?.lines[index];
  const discount = line.discountPercent.trim();
  const off = moneyString().safeParse(discount).success && dec(discount).gt(0) ? asWritten(discount) : null;
  return (
    <li className="bill-amount">
      <span>{name} · {line.qty.trim()} × {formatMoney(line.rate.trim())}{off === null ? '' : ` · ${t('sales.quick.sold.discount', { discount: off })}`}</span>
      <strong>{priced?.itemId === line.itemId ? formatMoney(priced.lineTotal) : ''}</strong>
    </li>
  );
}

function TicketSummary({ figures }: { figures: Figures | null }) {
  const { control } = useFormContext<QuickBillInput>();
  const lines = useWatch({ control, name: 'lines' });
  const partyId = useWatch({ control, name: 'partyId' });
  const party = usePartyName(partyId);
  return (
    <>
      <h2>{t('sales.quick.ticket')}</h2>
      {/* Who the bill is for, said where the money is taken. */}
      <p className="bill-to">{partyId === '' ? t('sales.quick.sold.counter') : t('sales.quick.sold.to', { name: party?.name ?? t('loading') })}</p>
      <ul className="bill-sold">{lines.map((l, i) => <SoldLine key={`${i}-${l.itemId}`} index={i} figures={figures} />)}</ul>
    </>
  );
}

/** Below the screen's left column, and inside the form only to sit there: Enter in one of its boxes must not save the bill. */
function Below({ children }: { children: ReactNode }) {
  return (
    <div className="bill-below" onKeyDown={(e) => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.currentTarget.contains(e.target)) e.preventDefault(); }}>
      {children}
    </div>
  );
}

/** The accounts a UPI or bank payment is paid into: the money accounts that are not cash (GET /money-accounts, money_accounts:read), or
 * 'hidden' when the person can't read them. */
function useUpiAccounts(): { value: string; label: string }[] | 'hidden' {
  const q = useApiQuery(listMoneyAccounts, {});
  if (q.error !== null) return 'hidden';
  return (q.data?.items ?? []).filter((a) => !a.cash).map((a) => ({ value: a.id, label: a.name }));
}

const entered = (payments: QuickBillInput['payments']) => payments.map((p) => p.amount.trim()).filter((a) => moneyString().safeParse(a).success);

/** What the payments entered add up to: a figure for the person at the till, not the bill's total (the server works that out). */
function PaymentsTotal() {
  const { control } = useFormContext<QuickBillInput>();
  const payments = useWatch({ control, name: 'payments' });
  const amounts = entered(payments);
  return amounts.length === 0 ? <p>{t('sales.quick.payments.none')}</p> : <p>{t('sales.quick.payments.total', { amount: formatMoney(sum(amounts)) })}</p>;
}

/** Payments, split as the customer pays. A new payment starts with what is still left to pay and, when there is one account to pay into, that
 * account. What is left is the server's total less the amounts entered now: the preview's own `left` lags a payment just added. */
export function Payments({ figures, hint = 'sales.quick.payments.hint' }: { figures: Figures | null; hint?: 'sales.quick.payments.hint' | 'sales.invoice.direct.payments.hint' }) {
  const { control } = useFormContext<QuickBillInput>();
  const { fields, append, remove } = useFieldArray({ control, name: 'payments' });
  const payments = useWatch({ control, name: 'payments' });
  const accounts = useUpiAccounts();
  const hold = useWatch({ control, name: 'mode' }) === 'hold';
  // A bill being read again has no figures for a moment: the last total stands, but only while the payments alone have changed.
  const bill = billKey(useWatch({ control }));
  const [known, setKnown] = useState(figures);
  if (figures !== null && figures !== known) setKnown(figures);
  const rest = known?.of !== bill ? null : dec(known.total).minus(sum(entered(payments)));
  const left = rest === null ? null : rest.gt(0) ? roundMoney(rest) : '';
  const fillLater = useFillLater(left);
  const start = (m: (typeof PAYMENT_METHODS)[number]) => {
    fillLater(left === null ? fields.length : null);
    append({ ...blankPayment(m), amount: left ?? '', accountId: (m === 'upi' || m === 'bank') && accounts !== 'hidden' && accounts.length === 1 ? accounts[0]!.value : '' });
  };
  return (
    <fieldset>
      <legend>{t('sales.quick.payments')}</legend>
      <p className="kit-field-hint">{t(hint)}</p>
      {fields.map((f, i) => {
        const method = payments[i]?.method ?? f.method;
        return (
          <fieldset key={f.id} className="bill-pay">
            <legend>{t('sales.quick.payment', { n: String(i + 1) })}: {t(`sales.quick.payment.method.${method}`)}</legend>
            <TextField name={`payments.${i}.amount`} label={t('sales.quick.payment.amount')} inputMode="decimal" autoComplete="off" />
            {method === 'upi' || method === 'bank' ? (
              <>
                <SelectField name={`payments.${i}.accountId`} label={t('sales.quick.payment.account')} placeholder={t('sales.quick.payment.account.none')} options={accounts === 'hidden' ? [] : accounts} />
                <TextField name={`payments.${i}.reference`} label={t(`sales.quick.payment.reference.${method}`)} hint={method === 'upi' ? t('sales.quick.payment.reference.upi.hint') : undefined} autoComplete="off" />
              </>
            ) : null}
            {method === 'card' && !hold ? (
              <TextField name={`payments.${i}.approvalCode`} label={t('sales.quick.payment.approval')} hint={t('sales.quick.payment.approval.hint')} autoComplete="off" />
            ) : null}
            <button type="button" className="bill-x" aria-label={t('sales.quick.payment.remove', { n: String(i + 1) })} onClick={(e) => removeThen(e.currentTarget, () => { fillLater(null); remove(i); }, [`.bill-pay:nth-of-type(${i + 1}) input`, '.bill-chips button'])}>×</button>
          </fieldset>
        );
      })}
      <PaymentsTotal />
      <div className="kit-actions bill-chips">
        {PAYMENT_METHODS.filter((m) => (m !== 'upi' && m !== 'bank') || accounts !== 'hidden').map((m) => (
          <button key={m} type="button" className="kit-button" onClick={() => start(m)}>{t(`sales.quick.payment.add.${m}`)}</button>
        ))}
      </div>
      {accounts === 'hidden' ? <p>{t('sales.quick.payment.upi.hidden')}</p> : null}
    </fieldset>
  );
}

/** The foot of the ticket (the foot of the screen on a phone): the total, a line under it, and the main button. */
export function Foot({ figures, sub, children }: { figures: Pick<Figures, 'total'> | null; sub: string; children: ReactNode }) {
  return (
    <SaveBar>
      <div className="bill-sum">
        <p className="bill-total"><span>{t('sales.quick.done.total')}</span><span>{figures === null ? '—' : formatMoney(figures.total)}</span></p>
        <p className="kit-field-hint">{sub}</p>
      </div>
      {children}
    </SaveBar>
  );
}

/** The save button says what it does: the bill is saved, or held for an approval. */
export function SubmitLabel({ figures, save = 'sales.quick.save', cancel }: { figures: Figures | null; save?: 'sales.quick.save' | 'sales.invoice.save'; cancel?: ReactNode }) {
  const { control } = useFormContext<QuickBillInput>();
  const mode = useWatch({ control, name: 'mode' });
  const [partyId, locationId] = useWatch({ control, name: ['partyId', 'locationId'] });
  const lines = useWatch({ control, name: 'lines' });
  // New invoice says what the total is waiting for.
  const why = save !== 'sales.invoice.save' ? null : partyId === '' ? 'customer' : locationId === '' ? 'place' : lines.length === 0 ? 'lines'
    : lines.some((l) => l.rate.trim() === '') ? 'rate' : null;
  // It appears where "Go to payment" was, so it waits a moment: the rest of a double or triple click or tap does nothing.
  const [justShown, setJustShown] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setJustShown(false), 500);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Foot figures={figures} sub={figures === null ? (why === null ? '\u00a0' : t(`sales.invoice.direct.total.${why}`))
      // More than the bill is refused on save, so it is said beside the total first.
      : dec(figures.paid).gt(figures.total) ? t('sales.quick.foot.over', { amount: formatMoney(dec(figures.paid).minus(figures.total).toString()) }) : `${t('sales.quick.done.paid')} ${formatMoney(figures.paid)} · ${t('sales.quick.done.left')} ${formatMoney(figures.left)}`}>
      {cancel}
      <SubmitButton disabled={justShown} missing={lines.length === 0 ? t('sales.quick.line.none') : undefined}>{t(mode === 'hold' ? 'sales.quick.hold' : save)}</SubmitButton>
    </Foot>
  );
}

/** The place the goods leave from: the only place there is is chosen already. */
export function PlaceBox({ options }: { options: { value: string; label: string }[] }) {
  const { setValue, getValues } = useFormContext<QuickBillInput>();
  const only = options.length === 1 ? options[0]!.value : '';
  useEffect(() => { if (only !== '' && getValues('locationId') === '') setValue('locationId', only); }, [only, getValues, setValue]);
  return <SelectField name="locationId" label={t('sales.quick.place')} placeholder={t('sales.quick.place.none')} options={options} />;
}

/** The button that goes to payment: it needs a line, and goes only when the lines are right (a quantity of 0 or none is said on its line). */
function ToPayment({ figures, refusalRef, onClick }: { figures: Figures | null; refusalRef: RefObject<readonly Issue[]>; onClick: () => void }) {
  const { control, trigger, setError } = useFormContext<QuickBillInput>();
  const n = useWatch({ control, name: 'lines' }).length;
  return (
    <Foot figures={figures} sub={t('sales.quick.lines.n', { n: String(n) })}>
      <ActButton primary missing={n === 0 ? t('sales.quick.line.none') : undefined} onClick={async () => {
        if (!(await trigger('lines'))) return;
        const refused = refusalRef.current.filter((i) => i.path[0] === 'lines'); // Refused by the server already: said on its line (D-061).
        refused.forEach((i, k) => setError(i.path.join('.') as `lines.${number}.qty`, { message: i.message }, { shouldFocus: k === 0 }));
        if (refused.length === 0) onClick();
      }}>{t('sales.quick.to.payment')}</ActButton>
    </Foot>
  );
}

export type Step = 'items' | 'payment';

/** The form, in two steps: the products on the ticket, then payment (how it is paid, Validate). `refused` is set when a
 * save was refused in a way a hold answers; `figures` are the preview's, kept by the page. */
export function QuickBillForm({ labelledBy, initial, refused, figures, below, step, onStep: setStep, onFigures, onSubmit }: {
  labelledBy: string; initial: QuickBillInput; refused: Refusal; below: ReactNode;
  figures: Figures | null;
  step: Step; onStep: (step: Step) => void;
  onFigures: (figures: Figures | null) => void;
  onSubmit: (values: QuickBillValues) => Promise<unknown>;
}) {
  const places = usePlaces('');
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const refusalRef = useRef<readonly Issue[]>([]);
  // Focus goes to the step's heading when the step changes (not on the first draw).
  useEffect(() => { if (moved.current) heading.current?.focus(); moved.current = true; }, [step]);
  // A select's chosen value is lost if its options arrive after it, so the form waits for the places.
  if (!places.ready) return <><p>{t('loading')}</p>{below}</>;
  return (
    <Form aria-labelledby={labelledBy} schema={quickBillSchema} saved={false} messages={QUICK_BILL_MESSAGES} defaultValues={initial}
      // The server's sentence already says what to do; its note on the payments says it a second time.
      mapIssues={(issues) => issues.filter((i) => i.code !== 'walk_in_pays_in_full')}
      onSubmit={async (v) => {
        if (step === 'items') { setStep('payment'); return false; }
        return onSubmit(v);
      }}>
      <h2 ref={heading} tabIndex={-1} className="visually-hidden">{t(`sales.quick.step.${step}`)}</h2>
      {step === 'items' ? (
        <Counter figures={figures} foot={<ToPayment figures={figures} refusalRef={refusalRef} onClick={() => setStep('payment')} />}
          below={<Below>{below}</Below>}
          before={<><CustomerBox /><TextField name="businessDate" label={t('sales.quick.date')} type="date" /><PlaceBox options={places.options} /></>}>
          <Preview onFigures={onFigures} refusalRef={refusalRef} />
        </Counter>
      ) : (
        <div className="bill" ref={keepClearOfBar}>
          <div className="bill-main bill-card">
            <Payments figures={figures} />
            <TextAreaField name="notes" label={t('sales.quick.notes')} />
            <HoldChoice figures={figures} refused={refused} />
            {/* Their rates are set on the ticket, so a customer picked here goes back to it. */}
            <BuyerBox onUse={() => setStep('items')} />
          </div>
          <div className="bill-card bill-side">
            <div className="bill-body"><TicketSummary figures={figures} /><Preview onFigures={onFigures} /></div>
            {/* Short on screen, so a second press of "Go to payment" never lands on it. */}
            <SubmitLabel figures={figures} cancel={<button type="button" className="kit-button bill-cancel" aria-label={t('sales.quick.to.items')} onClick={() => setStep('items')}>{t('sales.quick.back')}</button>} />
          </div>
          <Below>{below}</Below>
        </div>
      )}
    </Form>
  );
}
