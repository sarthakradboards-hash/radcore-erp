'use client';
// "Register payment" on a posted invoice (RAD-222) or purchase bill (RAD-223): a receipt from the customer, or a payment to
// the supplier, in one dialog, applied to this document and to any of the party's other open ones (BRD AC-03). Recording and
// applying are two saves; if the second is refused the money stands recorded, so the screen names it and links to it, and
// nothing is recorded twice. It warns of the party's money already waiting for approval or not yet applied.
import { allocatePaymentContract, getPartyStatement, getToPay, listPaymentsContract, listToPay, recordPaymentContract } from '@radcore/lib-accounts/contract';
import { dec, formatMoney, indiaDate, isMasked, looksLikeCardNumber, moneyString, sum } from '@radcore/lib-common';
import { getPurchaseBill, listPurchaseBills } from '@radcore/lib-purchasing/contract';
import { getInvoice, listInvoices } from '@radcore/lib-sales/contract';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { CloseButton, Dialog } from '../../../../components/ui/dialog/dialog.tsx';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextField } from '../../../../components/ui/form/fields.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { ApiError } from '../../../../lib/api-client.ts';
import { readAnew, readListAnew, useApiList, useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { SUPPLIER_MESSAGES } from '../../accounts/payments/allocate-form.tsx';
import { PAYMENT_MESSAGES, useSameReference } from '../../accounts/payments/payment-form.tsx';
import type { Bill } from '../../purchases/bills/bill-shared.tsx';
import { useMoneyAccounts } from '../money-accounts.ts';
import { paymentSplit, splitSchema, type OpenDoc } from './split.ts';
import type { Invoice } from './shared.ts';

type Side = 'receipt' | 'payment';
type Target = { side: Side; table: string; id: string; partyId: string; date: string; due: string | null; others: readonly OpenDoc[];
  /** The page is about no one document (a supplier's): every open one has its own box, `others` holds them all, and the
   * payment is what the boxes add up to. */
  each?: true };

const shape = recordPaymentContract.input.shape;
/** The payment screen's rules for these boxes: more than nothing, an account, never card digits; and the split within what's open. */
const paySchema = (others: readonly OpenDoc[], doc: { date: string; due: string }, each?: true) => splitSchema(others, doc, {
  // With a box for each document there is no total to type: it is added up on save.
  amount: each ? z.string() : z.string().trim().refine((a) => moneyString().safeParse(a).success && dec(a).gt(0), t('books.pay.err.amount')).pipe(shape.amount),
  accountId: z.string().min(1, t('books.pay.err.account')).pipe(shape.accountId),
  businessDate: shape.businessDate,
  reference: z.string().trim().refine((r) => !looksLikeCardNumber(r), t('books.pay.err.card.digits')),
}).superRefine((v, ctx) => {
  if (each && (v as unknown as { split: string[] }).split.every((a) => a === '')) {
    ctx.addIssue({ code: 'custom', path: ['split', 0], message: t('books.pay.err.amount') });
  }
});
type Values = z.output<ReturnType<typeof paySchema>>;

/** What the boxes come to: the payment about to be recorded. */
function Total({ side }: { side: Side }) {
  const { control } = useFormContext<Values>();
  const split: string[] = useWatch({ control, name: 'split' });
  const typed = split.map((a) => a.trim()).filter((a) => moneyString().safeParse(a).success);
  return <p>{t(side === 'receipt' ? 'books.pay.each.total.receipt' : 'books.pay.each.total', { amount: formatMoney(sum(typed)) })}</p>;
}

/** What this document gets of the amount entered, once the others have theirs. */
function ThisGets({ target }: { target: Target & { due: string } }) {
  const { control } = useFormContext<Values>();
  const amount: string = useWatch({ control, name: 'amount' });
  const split: string[] = useWatch({ control, name: 'split' });
  const gets = paymentSplit(amount, split, target.due);
  return <p>{t(target.side === 'receipt' ? 'books.pay.split.this.receipt' : 'books.pay.split.this.payment', { amount: formatMoney(gets) })}</p>;
}

function PaymentDialog({ target, warnings, onClose, onSubmit }: {
  target: Target & { due: string }; warnings: React.ReactNode; onClose: () => void; onSubmit: (values: Values, open: () => boolean, sameReference: ReturnType<typeof useSameReference>) => Promise<void>;
}) {
  // Held by the dialog, so closing it, or saving, forgets what was already asked.
  const sameReference = useSameReference();
  // Cancel, Escape and × work while a save is waiting on its read, and the save must know (RAD-265).
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const accounts = useMoneyAccounts();
  const receipt = target.side === 'receipt';
  return (
    <FormDialog open onOpenChange={(isOpen) => { if (!isOpen) onClose(); }} title={t('sales.invoice.pay')} schema={paySchema(target.others, target, target.each)}
      messages={receipt ? PAYMENT_MESSAGES : SUPPLIER_MESSAGES}
      defaultValues={{ amount: target.each ? '' : target.due, accountId: '', businessDate: indiaDate(new Date()), reference: '',
        split: target.others.map((d) => (target.each && d.id === target.id ? d.open : '')) }}
      description={t(target.each ? (receipt ? 'books.pay.each.about.receipt' : 'books.pay.each.about') : receipt ? 'sales.invoice.pay.over' : 'books.pay.split.over.payment')}
      cancel={t('sales.cancel')} action={t('sales.invoice.pay')} onSubmit={(v) => onSubmit(v, () => mounted.current, sameReference)}>
      {warnings}
      {target.each ? null : <TextField name="amount" label={t('sales.invoice.pay.amount')} inputMode="decimal" autoComplete="off" />}
      <SelectField name="accountId" label={t('sales.invoice.pay.account')} placeholder={t('sales.invoice.pay.account.none')}
        options={Array.isArray(accounts) ? accounts : []} />
      <TextField name="businessDate" label={t('sales.invoice.pay.date')} type="date" />
      <TextField name="reference" label={t('sales.invoice.pay.reference')} autoComplete="off" />
      {target.others.length === 0 ? null : (
        <fieldset className="kit-field kit-field-full">
          <legend>{t(target.each ? 'books.pay.each.legend' : receipt ? 'books.pay.split.legend.receipt' : 'books.pay.split.legend.payment')}</legend>
          {target.others.map((d, i) => (
            <TextField key={`${d.table}:${d.id}`} name={`split.${i}`} inputMode="decimal" autoComplete="off"
              label={t('books.pay.split.box', { document: d.label, open: formatMoney(d.open) })} />
          ))}
          {target.each ? <Total side={target.side} /> : <ThisGets target={target} />}
        </fieldset>
      )}
    </FormDialog>
  );
}

/** The party's receipts or payments that haven't reached a document yet: waiting for approval, or posted with money left. */
function useLoose(target: Pick<Target, 'side' | 'partyId'> | null) {
  const may = useMe().permissions.includes('payments:read') && target !== null;
  const filter = { partyId: target?.partyId ?? '', kind: target?.side ?? 'receipt' } as const;
  const waiting = useApiList(listPaymentsContract, { filter: { ...filter, status: 'draft' } }, { enabled: may });
  const posted = useApiList(listPaymentsContract, { filter: { ...filter, status: 'posted' } }, { enabled: may });
  // shortcut: the newest page of each only; an older unapplied one is missed, and a server filter would be the fix.
  return { failed: waiting.error !== null || posted.error !== null, waiting: waiting.items.filter((p) => p.awaitingApproval), unapplied: posted.items.filter((p) => p.left !== null && dec(p.left).gt(0)) };
}

/** The button that opened the dialog goes once money is saved, taking the keyboard with it: the page's heading takes it.
 * WebKit doesn't focus a pressed button but the `main` around it, so that counts as lost too (RAD-269). */
const toHeading = (options?: FocusOptions) => setTimeout(() => {
  const heading = document.querySelector<HTMLElement>('#main h1');
  const at = document.activeElement;
  if (heading === null || (at !== document.body && at?.id !== 'main')) return;
  heading.tabIndex = -1;
  heading.focus(options);
}, 0);

/** What is owed on the document and on the party's other open ones; `due` null when it can't be told. */
type Balance = Pick<Target, 'due' | 'others'>;

/** A read behind what's offered: a failed refresh keeps the old figures, and paying them again would pay twice. */
type Read = { error: unknown; refetch: () => unknown };

/** `party` names whose waiting money is warned of where there is no document left to start on. */
function usePayment(target: Target | null, mayPay: boolean, reads: readonly Read[], read: (on: Target) => Promise<Balance>,
  party: Pick<Target, 'side' | 'partyId'> | null = target) {
  const stale = reads.some((r) => r.error !== null);
  // The notice is announced, and when a retry clears it the button that had focus goes with it.
  const retried = useRef(false);
  useEffect(() => {
    // The button goes with the figures, and may have had the focus.
    // Not scrolled: a refresh in the background fails while the person reads elsewhere on the page.
    if (stale) { later(t('books.pay.stale')); toHeading({ preventScroll: true }); }
    else if (retried.current) { retried.current = false; toHeading(); }
  }, [stale]);
  const { permissions } = useMe();
  const invalidates = [listPaymentsContract, getPartyStatement, getPurchaseBill, listPurchaseBills, getInvoice, listInvoices, getToPay, listToPay];
  const record = useApiMutation(recordPaymentContract, { invalidates });
  const allocate = useApiMutation(allocatePaymentContract, { invalidates });
  const loose = useLoose(party);
  // As it was when the dialog opened: a refetch mustn't move a typed amount onto another bill.
  const [open, setOpen] = useState<(Target & { due: string }) | null>(null);
  const [unapplied, setUnapplied] = useState<{ id: string; text: string } | null>(null);
  // The document money was saved for but not (yet) applied to: its due is unchanged, so offering again would record it twice.
  // shortcut: forgotten on reload; the warnings below still name what is waiting or unapplied.
  const [held, setHeld] = useState('');
  const receipt = (target ?? party)?.side === 'receipt';
  // A retry that fails is over: a later refresh that works in the background must not move the page to the heading.
  const retry = async () => {
    retried.current = true;
    const all = await Promise.all(reads.map((r) => r.refetch() as Promise<{ error: unknown }>));
    if (all.some((a) => a.error !== null)) retried.current = false;
  };
  const [asking, setAsking] = useState(false);
  // The balance is asked on the press: someone else may have taken money since this page read it (RAD-265).
  const press = async (on: Target) => {
    if (asking) return;
    setAsking(true);
    try {
      const { due, others } = await read(on);
      if (due !== null && dec(due).gt(0)) setOpen({ ...on, due, others });
      else {
        later(t('books.pay.nothingOwed'));
        reads.forEach((r) => void r.refetch());
        toHeading();
      }
    } catch {
      // The failed read marks the figures stale: the notice below says so and offers the retry.
    } finally {
      setAsking(false);
    }
  };

  const may = mayPay && !stale && target !== null && target.due !== null && dec(target.due).gt(0)
    && permissions.includes('payments:write') && permissions.includes('money_accounts:read');

  const amountText = (p: { number: string | null; left: string | null; amount: string }) =>
    `${p.number ?? t('books.pay.list.waiting')}, ${formatMoney(p.left ?? p.amount)}`;
  const links = [
    ...loose.waiting.map((p) => ({ p, text: t(receipt ? 'books.pay.loose.waiting.receipt' : 'books.pay.loose.waiting.payment', { amount: formatMoney(p.amount) }) })),
    ...loose.unapplied.map((p) => ({ p, text: t(receipt ? 'books.pay.loose.unapplied.receipt' : 'books.pay.loose.unapplied.payment', { which: amountText(p) }) })),
  ];
  // The alert for a save that just failed to apply already names that one.
  const shownLinks = links.filter(({ p }) => p.id !== unapplied?.id);
  const warnings = (
    <>
      {loose.failed ? <p className="admin-notice">{t('books.pay.loose.unread')} <Link href="/accounts/payments">{t('books.nav.pay')}</Link></p> : null}
      {shownLinks.slice(0, 3).map(({ p, text }) => (
        <p key={p.id} className="admin-notice">{text} <Link href={`/accounts/payments/${p.id}`}>{t(receipt ? 'books.pay.loose.open.receipt' : 'books.pay.loose.open.payment')}</Link></p>
      ))}
      {shownLinks.length > 3 ? <p className="admin-notice">{t('books.pay.loose.more', { count: String(shownLinks.length - 3) })} <Link href="/accounts/payments">{t('books.nav.pay')}</Link></p> : null}
    </>
  );

  return {
    button: may && held !== target.id ? (
      <button type="button" className="kit-button kit-button-primary" aria-disabled={asking} aria-busy={asking} onClick={() => void press(target)}>{t('sales.invoice.pay')}</button>
    ) : null,
    dialog: (
      <>
        {stale ? (
          <p className="admin-notice">{t('books.pay.stale')} <button type="button" className="kit-button" onClick={() => void retry()}>{t('error.retry')}</button></p>
        ) : null}
        {warnings}
        {unapplied === null ? null : (
          <p role="alert" className="kit-form-alert">{unapplied.text} <Link href={`/accounts/payments/${unapplied.id}`}>{t(receipt ? 'sales.invoice.pay.open' : 'books.pay.loose.open.payment')}</Link></p>
        )}
        {open !== null && target !== null ? (
          <PaymentDialog target={open} warnings={warnings} onClose={() => { setOpen(null); if (stale) toHeading(); }} onSubmit={async (v, stillOpen, sameReference) => {
            const { reference, split, ...values } = v;
            const amount = open.each ? shape.amount.parse(sum(split.filter((a) => a !== '')).toFixed(2)) : v.amount;
            // Read again before any money is recorded. What was typed stays; a second press records it on the new figures.
            const now = await read(open);
            if (!stillOpen()) return;
            const due = now.due ?? '0.00';
            const others = open.others.map((d) => ({ ...d, open: now.others.find((o) => o.id === d.id)?.open ?? '0.00' }));
            const elsewhere = others.some((d, i) => split[i] !== '' && dec(split[i]!).gt(d.open));
            if (elsewhere || dec(paymentSplit(amount, split, open.due)).gt(due)) {
              setOpen({ ...open, due, others });
              const message = t(open.each ? 'books.pay.changed.each' : elsewhere ? 'books.pay.changed.other' : 'books.pay.changed', { due: formatMoney(due) });
              throw new ApiError(409, { code: 'balance_changed', message, requestId: '', issues: [] });
            }
            const target = { ...open, due };
            const typed = { ...values, amount, ...(reference === '' ? {} : { reference }) };
            const saved = await sameReference(typed, (ok) => record.submit({ kind: target.side, partyId: target.partyId, ...typed, ...ok }));
            setOpen(null);
            setHeld(target.id);
            toHeading();
            if (saved.status !== 'posted') {
              const waits = t(receipt ? 'sales.invoice.pay.waiting' : 'books.pay.waiting.payment');
              later(split.some((a) => a !== '') ? `${waits} ${t(target.each ? 'books.pay.waiting.each' : 'books.pay.waiting.split')}` : waits);
              return;
            }
            const number = saved.number ?? '';
            const gets = paymentSplit(amount, split, target.due);
            const lines = [
              ...(dec(gets).gt(0) ? [{ documentTable: target.table, documentId: target.id, amount: gets }] : []),
              ...target.others.flatMap((d, i) => (split[i] === '' ? [] : [{ documentTable: d.table, documentId: d.id, amount: split[i]! }])),
            ];
            // Nothing owed any more and nothing split: it stays on account.
            if (lines.length === 0) {
              setHeld('');
              later(t('books.pay.recorded', { number }));
              return;
            }
            try {
              await allocate.submit({ id: saved.id, businessDate: v.businessDate, lines });
              setHeld('');
              later(t(receipt ? (target.each ? 'books.pay.done.each.receipt' : 'sales.invoice.pay.done') : target.each ? 'books.pay.done.each' : 'books.pay.done.payment', { number }));
            } catch (e) {
              // A refusal means nothing was applied; a lost answer doesn't say either way.
              let text = e instanceof ApiError
                ? t(receipt ? 'sales.invoice.pay.unapplied' : 'books.pay.unapplied.payment', { number, why: (receipt ? PAYMENT_MESSAGES : SUPPLIER_MESSAGES)[e.code] ?? e.message })
                : t(receipt ? 'books.pay.unsure.receipt' : 'books.pay.unsure.payment', { number });
              // Refused because this document is now paid in full: another press got there first, so this may be twice.
              const paid = e instanceof ApiError && e.code === 'exceeds_document'
                && await read(target).then((n) => n.due !== null && dec(n.due).isZero(), () => false);
              if (paid) text = `${text} ${t(receipt ? 'books.pay.twice.receipt' : 'books.pay.twice.payment')}`;
              setUnapplied({ id: saved.id, text });
            }
          }} />
        ) : null}
        {/* Nothing left to start on (the fresh read found it all paid): said, not dropped, or the person may think they paid. */}
        {open !== null && target === null ? (
          <Dialog open onOpenChange={(isOpen) => { if (!isOpen) { setOpen(null); toHeading(); } }} title={t('sales.invoice.pay')}
            description={t('books.pay.nothingLeft')}>
            <div className="kit-actions"><CloseButton>{t('books.pay.close')}</CloseButton></div>
          </Dialog>
        ) : null}
      </>
    ),
  };
}

export function useInvoicePayment(invoice: Invoice | undefined, page: Read) {
  const { permissions } = useMe();
  const today = indiaDate(new Date());
  const mayRead = invoice?.status === 'posted' && permissions.includes('receivables:read');
  const client = useQueryClient();
  const asked = { id: invoice?.partyId ?? '', from: today, to: today };
  const statement = useApiQuery(getPartyStatement, asked, { enabled: mayRead });
  // What is open on this invoice; a bill the statement no longer lists is paid.
  const balance = (open: NonNullable<typeof statement.data>['openBills'] | undefined): Balance => {
    const mine = open?.find((b) => b.table === 'invoices' && b.id === invoice!.id);
    return {
      due: open === undefined ? null : mine?.open ?? '0.00',
      others: (open ?? []).filter((b) => b !== mine && dec(b.open).gt(0))
        .map((b) => ({ table: b.table, id: b.id, label: b.documentNumber ?? b.entryNumber, open: b.open, date: b.date })),
    };
  };
  const { due, others } = balance(mayRead ? statement.data?.openBills : undefined);
  const target: Target | null = mayRead ? { side: 'receipt', table: 'invoices', id: invoice.id, partyId: invoice.partyId, date: invoice.businessDate, due, others } : null;
  // The statement only for those who read it: refetch() runs a switched-off query too, and the refusal would stick.
  const read = async () => balance((await readAnew(client, getPartyStatement, asked)).openBills);
  return { due, ...usePayment(target, true, mayRead ? [page, statement] : [page], read) };
}

export function useBillPayment(bill: Bill | undefined, page: Read) {
  const posted = bill?.status === 'posted';
  const client = useQueryClient();
  const asked = { filter: { supplierId: bill?.supplierId ?? '', open: true as const } };
  const list = useApiList(listPurchaseBills, asked, { limit: 50, enabled: posted });
  // Without cost:read the amount owed is masked, so there is nothing to pay from here (RAD-232).
  const owed = (b: Bill | undefined) => (b?.status === 'posted' && !isMasked(b.open) ? b.open : null);
  // shortcut: the first 50 open bills are offered for the split; the rest are applied from the payment's page.
  const rest = (rows: typeof list.items) => rows.flatMap((b) => (b.id === bill?.id || b.open === null || isMasked(b.open) || !dec(b.open).gt(0) ? []
    : [{ table: 'purchase_bills', id: b.id, label: `${b.number ?? ''} (${b.supplierInvoiceNumber})`, open: b.open, date: b.businessDate }]));
  const due = owed(bill);
  const others = rest(list.items);
  const target: Target | null = posted ? { side: 'payment', table: 'purchase_bills', id: bill.id, partyId: bill.supplierId, date: bill.businessDate, due, others } : null;
  const read = async () => {
    const [now, rows] = await Promise.all([readAnew(client, getPurchaseBill, { id: bill!.id }), readListAnew(client, listPurchaseBills, asked)]);
    return { due: owed(now), others: rest(rows) };
  };
  return { due, ...usePayment(target, !list.isPending, [page, list], read) };
}

/** The same from a supplier's To pay page (RAD-274): a box for each open bill, the one due first filled in.
 * Without cost:read the amounts are masked, so there is nothing to pay from here. */
export function useSupplierPayment(page: z.output<typeof getToPay.output> | undefined, read: Read) {
  const client = useQueryClient();
  type Bills = NonNullable<typeof page>['bills'];
  const payable = (bills: Bills) => bills.flatMap((b) => (typeof b.open === 'string' && dec(b.open).gt(0)
    ? [{ table: b.table, id: b.id, label: b.number ?? b.entryNumber, open: b.open, date: b.date }] : []));
  // What the document `id` is owed in these bills (none left: paid), and the others still open.
  const balance = (bills: Bills, id: string): Balance => {
    const open = payable(bills);
    // shortcut: one save applies to 50 documents at most; the rest are applied from the payment's page.
    return { due: open.find((b) => b.id === id)?.open ?? '0.00', others: open.slice(0, 50) };
  };
  const [first] = payable(page?.bills ?? []);
  const target: Target | null = page === undefined || first === undefined ? null : { side: 'payment', table: first.table, id: first.id,
    partyId: page.party.id, date: first.date, ...balance(page.bills, first.id), each: true };
  return usePayment(target, true, [read], async (on) => balance((await readAnew(client, getToPay, { id: on.partyId })).bills, on.id),
    page === undefined ? null : { side: 'payment', partyId: page.party.id });
}

/** The same from a customer's statement: a box for each open bill, the oldest filled in. */
export function useCustomerPayment(partyId: string, page: Read) {
  const { permissions } = useMe();
  const client = useQueryClient();
  const today = indiaDate(new Date());
  const asked = { id: partyId, from: today, to: today };
  const may = permissions.includes('receivables:read');
  const statement = useApiQuery(getPartyStatement, asked, { enabled: may });
  type Bills = NonNullable<typeof statement.data>['openBills'];
  const payable = (bills: Bills) => bills.filter((b) => dec(b.open).gt(0))
    .map((b) => ({ table: b.table, id: b.id, label: b.documentNumber ?? b.entryNumber, open: b.open, date: b.date }));
  // shortcut: one save applies to 50 documents at most; the rest are applied from the receipt's page.
  const balance = (bills: Bills, id: string): Balance => {
    const open = payable(bills);
    return { due: open.find((b) => b.id === id)?.open ?? '0.00', others: open.slice(0, 50) };
  };
  const bills = statement.data?.openBills ?? [];
  const [first] = payable(bills);
  const target: Target | null = first === undefined ? null : { side: 'receipt', table: first.table, id: first.id, partyId, date: first.date, ...balance(bills, first.id), each: true };
  return usePayment(target, true, may ? [page, statement] : [page], async (on) => balance((await readAnew(client, getPartyStatement, asked)).openBills, on.id),
    may ? { side: 'receipt', partyId } : null);
}
