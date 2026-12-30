// A quick bill as its form holds it (RAD-124 on RAD-115's contract): the date, the place, who it is for, its lines and its payments.
// A line holds its item, quantity, rate and discount, and (as a delivery's does) how many come from each batch (by the key
// stock-pick.tsx gives each) and its serials; it goes to the contract as batches with their quantities. A payment is cash, UPI
// (a bank payment into an account, with its reference) or a card (by the machine's approval code alone: card digits are refused
// here as the server refuses them). The checks are the contract's own; the tax, the total and what is left are the server's.
import { type In, indiaDate, looksLikeCardNumber, moneyString, quantityString } from '@radcore/lib-common';
import { courierIn, createQuickBill, holdQuickBill } from '@radcore/lib-sales/contract';
import type { RefObject } from 'react';
import { z } from 'zod';
import { t } from '../../../../lib/i18n/index.ts';
import { boxesOf, type ShipBoxes, shipBoxes, shipChange } from '../ship-to.tsx';

const shape = createQuickBill.input.shape;
const lineShape = shape.lines.element.shape;
const qtyBox = z.string().trim().refine((v) => v === '' || quantityString().safeParse(v).success, t('sales.quick.err.qty'));

const line = z.object({
  itemId: z.string().min(1, t('sales.quick.line.item.none')).pipe(lineShape.itemId),
  qty: lineShape.qty, rate: lineShape.rate, discountPercent: lineShape.discountPercent,
  pick: z.record(z.string(), qtyBox), serials: z.array(z.string()),
  /** The list rate the screen last put in the rate box, never sent: kept on the line so it outlives a change of step. */
  filled: z.string().nullable().optional(),
}).transform((l, ctx) => {
  const batches = Object.entries(l.pick).filter(([, qty]) => qty !== '').map(([key, qty]) => ({ batchId: key === 'unknown' ? null : key, qty }));
  if (batches.length === 0) {
    // On the quantity box, a field that is always drawn: `pick` itself has no box.
    ctx.addIssue({ code: 'custom', message: t('sales.quick.err.pick'), path: ['qty'] });
    return z.NEVER;
  }
  return { itemId: l.itemId, qty: l.qty, rate: l.rate, discountPercent: l.discountPercent, batches, serials: l.serials };
});

export const PAYMENT_METHODS = ['cash', 'upi', 'card', 'bank'] as const;
/** UPI and a bank transfer are both the contract's `bank` method (an account and a reference: the UPI UTR, the transfer's number). */
const intoAccount = (m: string) => m === 'upi' || m === 'bank';
const payment = z.object({
  method: z.enum(PAYMENT_METHODS), amount: z.string().trim(), accountId: z.string(), reference: z.string().trim(), approvalCode: z.string().trim(),
});
type PaymentBox = z.output<typeof payment>;

/** One payment as the contract takes it, with its issues at the boxes. A held bill's card carries no approval code yet: the machine's
 * code is given when the bill is completed, so a hold neither asks for it nor sends it. */
function mapPayment(p: PaymentBox, i: number, hold: boolean, ctx: z.RefinementCtx) {
  const at = (field: string, message: string) => ctx.addIssue({ code: 'custom', message, path: ['payments', i, field] });
  const amount = moneyString().safeParse(p.amount);
  if (!amount.success) at('amount', t('sales.quick.err.amount'));
  if (intoAccount(p.method) && p.accountId === '') at('accountId', t('sales.quick.err.account'));
  if (intoAccount(p.method) && p.reference !== '' && looksLikeCardNumber(p.reference)) at('reference', t('sales.quick.err.card.digits'));
  if (p.method === 'card' && !hold && p.approvalCode === '') at('approvalCode', t('sales.quick.err.approval'));
  if (p.method === 'card' && !hold && p.approvalCode !== '' && looksLikeCardNumber(p.approvalCode)) at('approvalCode', t('sales.quick.err.card.digits'));
  if (!amount.success) return z.NEVER;
  if (p.method === 'cash') return { method: 'cash' as const, amount: amount.data };
  if (p.method === 'card') return { method: 'card' as const, amount: amount.data, ...(hold ? {} : { approvalCode: p.approvalCode }) };
  return { method: 'bank' as const, amount: amount.data, accountId: p.accountId, ...(p.reference === '' ? {} : { reference: p.reference }) };
}

const buyerShape = holdQuickBill.input.shape.buyer.unwrap().shape;
/** A walk-in who leaves a balance (a hold, under sales:counter_credit): a name and a mobile, and the address a bill above the B2C limit
 * needs. Every box is text here; the pincode is checked with the contract's own rule, the rest when the hold is made. */
const buyerBox = z.object({ name: z.string().trim(), phone: z.string().trim(), addressLine1: z.string().trim(), city: z.string().trim(), pincode: z.string().trim() });

const boxes = z.object({
  /** "save": the bill whole; "hold": held for an approval and completed once it is given. */
  mode: z.enum(['save', 'hold']),
  businessDate: shape.businessDate,
  locationId: z.string().min(1, t('sales.quick.err.place')).pipe(shape.locationId),
  customer: z.enum(['counter', 'named']),
  partyId: z.string(),
  /** The customer's mobile as typed to find them: not sent to the server, only offered when the bill is done. */
  contactPhone: z.string().trim(),
  buyer: buyerBox,
  notes: z.string().trim().transform((s) => (s === '' ? null : s)).pipe(shape.notes),
  lines: z.array(line).min(1, t('sales.quick.line.none')).max(200, t('sales.lines.max')),
  payments: z.array(payment).max(10),
  // New invoice's own (RAD-255): how the goods leave, where to and with whom, and a due date; Quick bill leaves them as they start.
  handover: z.enum(['shop', 'sent']).default('shop'),
  shipTo: z.object({ name: z.string(), address: z.string(), stateCode: z.string() }).default(boxesOf(null)),
  courier: z.object({ name: z.string().trim(), trackingNumber: z.string().trim() }).default({ name: '', trackingNumber: '' }),
  dueDate: z.string().default(''),
});

/** The due date when one was typed, and for sent goods where to (only when the boxes were changed from the customer's own,
 * `filled`) and by which courier. The boxes are checked only while they show. */
function sending(v: z.output<typeof boxes>, filled: ShipBoxes, ctx: z.RefinementCtx): Pick<In<typeof createQuickBill>, 'dueDate' | 'handover'> {
  const due = v.dueDate === '' ? {} : { dueDate: v.dueDate };
  if (v.handover === 'shop') return due;
  const wrong = (at: string, issues: readonly { message: string; path: PropertyKey[] }[]) => {
    for (const i of issues) ctx.addIssue({ code: 'custom', message: i.message, path: [at, ...i.path] });
  };
  const ship = shipBoxes.safeParse(v.shipTo);
  if (!ship.success) wrong('shipTo', ship.error.issues);
  const { name, trackingNumber } = v.courier;
  const courier = name === '' && trackingNumber === '' ? undefined : courierIn.safeParse({ name, trackingNumber: trackingNumber === '' ? null : trackingNumber });
  if (courier !== undefined && !courier.success) wrong('courier', courier.error.issues);
  return { ...due, handover: { to: 'sent' as const, ...shipChange(ship.data ?? v.shipTo, filled),
    ...(courier?.success === true ? { courier: courier.data } : {}) } };
}

function toBill(v: z.output<typeof boxes>, ctx: z.RefinementCtx, filled: ShipBoxes = boxesOf(null)) {
  if (v.customer === 'named' && v.partyId === '') ctx.addIssue({ code: 'custom', message: t('sales.quick.err.party'), path: ['partyId'] });
  const bill = {
    ...(v.customer === 'named' ? { partyId: v.partyId } : {}), businessDate: v.businessDate, locationId: v.locationId, notes: v.notes, lines: v.lines,
    payments: v.payments.map((p, i) => mapPayment(p, i, v.mode === 'hold', ctx)),
    ...sending(v, filled, ctx),
  };
  const b = v.buyer;
  const named = v.mode === 'hold' && v.customer === 'counter' && (b.name !== '' || b.phone !== '');
  if (named && b.name === '') ctx.addIssue({ code: 'custom', message: t('sales.quick.err.buyer.name'), path: ['buyer', 'name'] });
  if (named && b.phone === '') ctx.addIssue({ code: 'custom', message: t('sales.quick.err.buyer.phone'), path: ['buyer', 'phone'] });
  if (named && b.pincode !== '' && !buyerShape.pincode.safeParse(b.pincode).success) {
    ctx.addIssue({ code: 'custom', message: t('sales.quick.err.buyer.pincode'), path: ['buyer', 'pincode'] });
  }
  const buyer = named ? {
    name: b.name, phone: b.phone, ...(b.addressLine1 === '' ? {} : { addressLine1: b.addressLine1 }), ...(b.city === '' ? {} : { city: b.city }),
    ...(b.pincode === '' ? {} : { pincode: b.pincode }),
  } : undefined;
  return { mode: v.mode, bill, phone: v.contactPhone, ...(buyer === undefined ? {} : { buyer }) };
}

export const quickBillSchema = boxes.transform((v, ctx) => toBill(v, ctx));
/** New invoice (RAD-249) asks for its customer on the box itself, so it says so even while a line is still wrong. */
/** A date box gives a half-typed date as empty, which would post on the default date: only the box itself can tell. */
function wholeDue(ctx: z.RefinementCtx) {
  if (typeof document === 'undefined' || document.querySelector<HTMLInputElement>('input[name="dueDate"]')?.validity.badInput !== true) return;
  ctx.addIssue({ code: 'custom', path: ['dueDate'], message: t('sales.invoice.dueDate.partial') });
}

export const newInvoiceSchema = (filledRef: RefObject<ShipBoxes>) => boxes.extend({ partyId: z.string().min(1, t('sales.quick.err.party')) })
  .transform((v, ctx) => { wholeDue(ctx); return toBill(v, ctx, filledRef.current); });
export type QuickBillInput = z.input<typeof quickBillSchema>;
export type QuickBillValues = z.output<typeof quickBillSchema>;

export const blankLine = { itemId: '', qty: '1', rate: '', discountPercent: '0', pick: {}, serials: [] as string[] };
export const blankPayment = (method: (typeof PAYMENT_METHODS)[number]) => ({ method, amount: '', accountId: '', reference: '', approvalCode: '' });

/** What a new bill starts from: today, the Counter customer, no line (the tiles add them), no payment. */
export const NEW_QUICK_BILL: QuickBillInput = {
  mode: 'save', businessDate: indiaDate(new Date()), locationId: '', customer: 'counter', partyId: '', contactPhone: '',
  buyer: { name: '', phone: '', addressLine1: '', city: '', pincode: '' }, notes: '', lines: [], payments: [],
  handover: 'shop', shipTo: boxesOf(null), courier: { name: '', trackingNumber: '' }, dueDate: '',
};

/** New invoice (RAD-249) is always for a named customer: without one the server would bill the Counter customer. */
export const NEW_DIRECT_INVOICE: QuickBillInput = { ...NEW_QUICK_BILL, customer: 'named' };

/** The rate box after the list rate changes (the item, the customer or the day): the rate this box filled in itself, or an empty box,
 * takes the new list rate (none when there is none); a rate someone typed is never touched. `filled` is the rate the box put in. */
export function rateAfterPrice(current: string, filled: string | null, listRate: string | null): { rate: string; filled: string | null } {
  if (current !== '' && current !== filled) return { rate: current, filled };
  return listRate === null ? { rate: '', filled: null } : { rate: listRate, filled: listRate };
}

/** The rate box when the item or its list rate changes: a new item starts from an empty box (the rate was for the old one, filled or
 * typed), then the list rate rules apply; so a list rate that is already known fills it at once. */
export function rateFor(itemChanged: boolean, current: string, filled: string | null, listRate: string | null): { rate: string; filled: string | null } {
  return itemChanged ? rateAfterPrice('', null, listRate) : rateAfterPrice(current, filled, listRate);
}

/** Why a save was refused in a way a hold may answer: a check needs an approval, or the Counter customer was left a balance. */
export type Refusal = 'override' | 'walk_in' | null;

/** The preview's check codes that need someone's approval: all but the Counter customer's balance (`walk_in_pays_in_full`), which is not an
 * approval but a balance only a named buyer can carry (it is told apart, and answered by the balance path of the hold choice). */
export const approvalIssues = (codes: readonly string[]): string[] => codes.filter((c) => c !== 'walk_in_pays_in_full' && c !== 'overpaid');

/** Whether the choice between saving and holding is drawn, and whether hold is its default. It is drawn when a check needs an approval
 * (the preview's approval issues), after a needs_override refusal, and for the Counter customer when the payments leave a balance (or a
 * save was refused for one) and the person may leave one (sales:counter_credit). Someone who may not is not offered a hold that could not
 * hold a balance. Hold is the default after a refusal a hold answers. When it is not drawn the mode is "save", so a hold chosen earlier
 * doesn't linger. */
export function holdChoiceState(o: { issues: number; refused: Refusal; counter: boolean; mayCredit: boolean; leftOver: boolean }): { shown: boolean; holdByDefault: boolean } {
  const balance = o.counter && o.mayCredit && (o.leftOver || o.refused === 'walk_in');
  const shown = o.issues > 0 || o.refused === 'override' || balance;
  return { shown, holdByDefault: shown && (o.refused === 'override' || (o.refused === 'walk_in' && o.mayCredit)) };
}
