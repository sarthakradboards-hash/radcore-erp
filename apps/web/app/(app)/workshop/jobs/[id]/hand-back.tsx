'use client';
// Create invoice (RAD-225 on handBackRepaired, jobs:hand_back): a repaired job at `ready` is billed from its approved estimate
// and handed back, paid now in cash or by card, or left to be paid later from the invoice (Register payment). A job under
// warranty has nothing to pay: the same step closes it, and says so. A bill the checks refuse can be sent for approval (RAD-231):
// it is then held on the job, which says where the approval stands, and is completed once approved or dropped. The server holds every rule.
import { dateString, formatMoney, indiaDate, moneyString } from '@radcore/lib-common';
import { completeJobBill, dropBill, getEstimate, getJob, getJobSupply, getJobWork, handBackRepaired, holdBill } from '@radcore/lib-service/contract';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { ApiError } from '../../../../../lib/api-client.ts';
import { readAnew, useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { issueWords } from '../../../sales/issue-words.ts';
import { QUICK_BILL_MESSAGES } from '../../../sales/quick-bill/shared.ts';
import { FailedNote } from '../../../../../components/ui/page-state.tsx';
import { useMoneyAccounts, useMoneyAccountsFault } from '../../../sales/money-accounts.ts';
import { PAYMENT_METHODS } from '../../../sales/quick-bill/quick-bill-values.ts';
import { MESSAGES } from './steps.tsx';
import { InvoiceDate } from '../../../sales/invoice-date.tsx';

// What the desk can act on, in its words: the quick bill's (cash over the day's limit, the card's code) and the job's own.
const BILL_MESSAGES: Partial<Record<string, string>> = { ...QUICK_BILL_MESSAGES, ...MESSAGES, series_full: t('sales.err.series_full'),
  overpaid: t('jobs.bill.err.overpaid'), not_approved: t('jobs.bill.err.not_approved'), not_repaired: t('jobs.bill.err.not_repaired'),
  no_estimate: t('jobs.bill.err.no_estimate'), quick_bill_held: t('jobs.bill.err.quick_bill_held'),
  version_changed: t('jobs.bill.err.version_changed'), not_held: t('jobs.bill.err.not_held'), no_override_needed: t('jobs.bill.err.no_override_needed'),
  bill_held: t('jobs.bill.err.bill_held') };
// Completing a bill that isn't approved yet is refused with needs_override too.
const COMPLETE_MESSAGES = { ...BILL_MESSAGES, needs_override: t('jobs.bill.err.notYet') };

/** A bill the checks refuse (needs_override) says what stops it and what can be done from here, sending it for approval among them. */
function refusal(e: unknown): unknown {
  if (!(e instanceof ApiError) || e.code !== 'needs_override') return e;
  const codes = e.envelope.issues.map((i) => i.code);
  const has = (...c: string[]) => codes.some((x) => c.includes(x));
  const advice = [has('over_limit', 'overdue') ? t('jobs.bill.override.credit') : '', has('no_list_rate') ? t('jobs.bill.override.rate') : '', t('jobs.bill.override.send')]
    .filter((x) => x !== '');
  const lead = codes.length === 0 ? [] : [t('jobs.bill.override.lead', { issues: [...new Set(codes)].map(issueWords).join('; ') })];
  return new ApiError(e.status, { ...e.envelope, message: [...lead, ...advice].join(' '), issues: [] });
}

/** Payment is for a bill with something to pay: not a warranty close, and no amount or code when it is left for later. */
function PaymentFields({ warranty }: { warranty: boolean }) {
  const method = useWatch({ name: 'method' });
  const accounts = useMoneyAccounts();
  const fault = useMoneyAccountsFault();
  const banks = accounts === 'hidden' || accounts === null ? [] : accounts.filter((a) => !a.cash);
  // With one account to pay into, it is already chosen, as at the counter.
  const only = banks.length === 1 && (method === 'upi' || method === 'bank') ? banks[0]!.value : null;
  const { setValue } = useFormContext<Values>();
  useEffect(() => { if (only !== null) setValue('accountId', only); }, [only, setValue]);
  if (warranty) return null;
  // Without the accounts there is nothing to pay UPI or a transfer into, so neither is offered.
  const methods = PAYMENT_METHODS.filter((m) => accounts !== 'hidden' || (m !== 'upi' && m !== 'bank'));
  return (
    <>
      <SelectField name="method" label={t('jobs.bill.method')} options={[...methods.map((m) => ({ value: m, label: t(`sales.quick.payment.method.${m}`) })),
        { value: 'later', label: t('jobs.bill.later') }]} />
      {fault !== null ? <FailedNote error={fault.error} retry={fault.retry} />
        : accounts === 'hidden' ? <p className="kit-field-hint">{t('sales.quick.payment.upi.hidden')}</p> : null}
      {method === 'later' ? null : <TextField name="amount" label={t('sales.invoice.pay.amount')} inputMode="decimal" autoComplete="off" />}
      {method === 'card' ? <TextField name="approvalCode" label={t('jobs.bill.code')} autoComplete="off" /> : null}
      {method === 'upi' || method === 'bank' ? (
        <>
          <SelectField name="accountId" label={t('sales.quick.payment.account')} placeholder={t('sales.quick.payment.account.none')} options={banks} />
          <TextField name="reference" label={t(`sales.quick.payment.reference.${method as 'upi' | 'bank'}`)} autoComplete="off" />
        </>
      ) : null}
    </>
  );
}

const schema = z.object({
  businessDate: dateString(), method: z.enum(['later', ...PAYMENT_METHODS]), amount: z.string().trim(), approvalCode: z.string().trim(),
  accountId: z.string(), reference: z.string().trim(),
}).superRefine((v, ctx) => {
  if (v.method === 'later') return;
  if (!moneyString().safeParse(v.amount).success) ctx.addIssue({ code: 'custom', path: ['amount'], message: t('books.pay.err.amount') });
  if ((v.method === 'upi' || v.method === 'bank') && v.accountId === '') ctx.addIssue({ code: 'custom', path: ['accountId'], message: t('sales.quick.err.account') });
  if (v.method === 'card' && v.approvalCode === '') ctx.addIssue({ code: 'custom', path: ['approvalCode'], message: t('jobs.bill.code.err') });
});
type Values = z.output<typeof schema>;

// UPI and a bank transfer are both the contract's `bank` method, as at the counter.
const paymentsOf = (v: Values) => (v.method === 'later' ? [] : [v.method === 'cash' ? { method: 'cash' as const, amount: v.amount }
  : v.method === 'card' ? { method: 'card' as const, amount: v.amount, approvalCode: v.approvalCode }
    : { method: 'bank' as const, amount: v.amount, accountId: v.accountId, ...(v.reference === '' ? {} : { reference: v.reference }) }]);

/** The button that sends the refused bill for approval, with what is typed in the dialog (checked first, as Create invoice checks it). */
function SendForApproval({ onSend }: { onSend: (v: Values) => Promise<void> }) {
  const form = useFormContext<Values>();
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (busy || !(await form.trigger())) return;
    setBusy(true);
    try {
      await onSend(form.getValues());
    } catch (e) {
      form.setError('root.server' as never, { type: 'hold', message: e instanceof ApiError ? BILL_MESSAGES[e.code] ?? e.envelope.issues[0]?.message ?? e.envelope.message : t('kit.form.offline') });
    } finally {
      setBusy(false);
    }
  };
  return <button type="button" className="kit-button" aria-disabled={busy} onClick={() => void send()}>{t('jobs.bill.send')}</button>;
}

/** What the page knows beyond its last read: the bill made, sent for approval (with its card count), or dropped. A failed refresh must not undo it,
 * and a good read made after a sent or dropped bill replaces it (another tab may have changed it since). */
export type Mark = { kind: 'billed'; invoice: { id: string; number: string } } | { kind: 'held'; orderId: string; cards: number; at: number } | { kind: 'dropped'; at: number } | null;

/** Whether the job's bill is held, as far as the page knows: its steps wait for the bill to be completed or dropped. */
export const isHeld = (mark: Mark, read: { bill: unknown } | undefined) => mark?.kind === 'held' || (mark?.kind !== 'dropped' && mark?.kind !== 'billed' && read?.bill != null);

export function HandBack({ id, status, warranty, toHeading, mark, onMark }: { id: string; status: string; warranty: boolean; toHeading: () => void; mark: Mark; onMark: (m: Mark) => void }) {
  const may = useMe().permissions.includes('jobs:hand_back');
  const ready = may && status === 'ready';
  const work = useApiQuery(getJobWork, { id }, { enabled: ready });
  // With a part of the estimate unfitted the bill is sure to be refused: the job goes back to repair instead (steps.tsx).
  const unfitted = useApiQuery(getJobSupply, { id }, { enabled: ready }).data?.fit.some((f) => !f.fitted) === true;
  // Without estimates:read the total can't be read, and the bill is still made: the amount is left empty.
  const mayRead = useMe().permissions.includes('estimates:read');
  const client = useQueryClient();
  const refresh = { invalidates: [getJob, getJobWork] };
  const bill = useApiMutation(handBackRepaired, refresh);
  const hold = useApiMutation(holdBill, refresh);
  const complete = useApiMutation(completeJobBill, refresh);
  const drop = useApiMutation(dropBill, refresh);
  useEffect(() => {
    if ((mark?.kind === 'held' || mark?.kind === 'dropped') && work.dataUpdatedAt > mark.at) onMark(null);
  }, [mark, onMark, work.dataUpdatedAt]);
  /** The dialog, with what is owed as asked when it was opened; `due` is undefined when it couldn't be read. */
  const [open, setOpen] = useState<{ due: string | null | undefined; needsApproval: boolean } | null>(null);
  const [opening, setOpening] = useState(false);
  const [refused, setRefused] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [dropping, setDropping] = useState(false);
  // Asked afresh on each open: a form keeps the amount it opened with, and a copy of the estimate already held (the
  // Estimate tab's) can be from before the job was ready, or from before the estimate last changed (RAD-264).
  const openBill = async () => {
    if (opening) return;
    setOpening(true);
    const asked = mayRead ? await readAnew(client, getEstimate, { id }).catch(() => undefined) : undefined;
    setOpening(false);
    // A line no price list holds is sure to need approval, so sending for it is offered at once.
    const needsApproval = asked?.lines.some((l) => l.noListRate) === true;
    setRefused(needsApproval);
    setOpen({ due: asked?.amountDue, needsApproval });
  };
  const total = open === null ? undefined : open.due === undefined ? t('jobs.bill.totalUnread')
    : open.due === null ? t('jobs.bill.noTotal') : t('jobs.bill.body', { total: formatMoney(open.due) });
  const name = t(warranty ? 'jobs.bill.warranty' : 'jobs.bill.create');
  // The held bill: what the page did, else the last read. `orderId` is null when someone else must act on it.
  const read = work.data?.bill ?? null;
  const held = mark?.kind === 'held' ? { orderId: mark.orderId as string | null, state: read?.state ?? 'waiting' as const, cards: mark.cards }
    : mark?.kind === 'dropped' || mark?.kind === 'billed' ? null : read;
  const cards = held?.cards ?? 0;
  const owed = useApiQuery(getEstimate, { id }, { enabled: completing && mayRead, staleTime: 0 }).data?.amountDue;
  const codesSchema = z.object({ businessDate: dateString(), codes: z.array(z.string().trim().min(1, t('jobs.bill.code.err'))) });
  return (
    <>
      {mark?.kind !== 'billed' ? null : <Link className="kit-button" href={`/sales/invoices/${mark.invoice.id}`}>{t('jobs.bill.open', { number: mark.invoice.number })}</Link>}
      {ready && held === null && mark?.kind !== 'billed' && work.data?.outcome === 'repaired' && !unfitted ? (
        <button type="button" className="kit-button kit-button-primary" aria-disabled={opening} aria-busy={opening} onClick={() => void openBill()}>{name}</button>
      ) : null}
      {!ready || held === null || mark?.kind === 'billed' ? null : (
        <>
          <p role="status">{t(held.orderId === null ? 'jobs.bill.held.other' : `jobs.bill.held.${held.state}` as 'jobs.bill.held.waiting')}</p>
          {held.orderId === null ? null : (
            <>
              {held.state !== 'approved' ? null : <button type="button" className="kit-button kit-button-primary" onClick={() => setCompleting(true)}>{t('jobs.bill.complete')}</button>}
              <button type="button" className="kit-button" onClick={() => setDropping(true)}>{t('jobs.bill.drop')}</button>
            </>
          )}
        </>
      )}
      {open === null ? null : (
        <FormDialog onOpenChange={() => setOpen(null)} title={name} {...(total === undefined ? {} : { description: total })}
          schema={schema} messages={BILL_MESSAGES} cancel={t('workshop.cancel')} action={name}
          defaultValues={{ businessDate: indiaDate(new Date()), method: warranty ? 'later' : 'cash', amount: warranty ? '' : open.due ?? '', approvalCode: '', accountId: '', reference: '' }}
          onSubmit={async (v) => {
            const done = await bill.submit({ id, businessDate: v.businessDate, payments: warranty ? [] : paymentsOf(v) }).catch((e: unknown) => {
              if (e instanceof ApiError && e.code === 'needs_override') setRefused(true);
              throw refusal(e);
            });
            onMark({ kind: 'billed', invoice: done.invoice });
            setOpen(null);
            toHeading();
            later(t(warranty ? 'jobs.bill.warranty.done' : 'jobs.bill.done', { number: done.invoice.number }));
          }}>
          <InvoiceDate label={t('sales.date')} />
          <PaymentFields warranty={warranty} />
          {open.needsApproval ? <p className="kit-field-hint">{t('jobs.bill.override.rate')} {t('jobs.bill.override.send')}</p> : null}
          {!refused ? null : <SendForApproval onSend={async (v) => {
            const payments = paymentsOf(v);
            const sent = await hold.submit({ id, businessDate: v.businessDate, payments });
            onMark({ kind: 'held', orderId: sent.orderId, cards: payments.filter((p) => p.method === 'card').length, at: Date.now() });
            setOpen(null);
            toHeading();
            later(t('jobs.bill.sent'));
          }} />}
        </FormDialog>
      )}
      {!completing ? null : (
        <FormDialog onOpenChange={setCompleting} title={t('jobs.bill.complete')} description={`${owed == null ? '' : `${t('jobs.bill.body', { total: formatMoney(owed) })} `}${t('jobs.bill.complete.body')}`} schema={codesSchema} messages={COMPLETE_MESSAGES}
          cancel={t('workshop.cancel')} action={t('jobs.bill.complete')} defaultValues={{ businessDate: indiaDate(new Date()), codes: Array.from({ length: cards }, () => '') }}
          onSubmit={async (v) => {
            const done = await complete.submit({ id, businessDate: v.businessDate, approvalCodes: v.codes });
            onMark({ kind: 'billed', invoice: done.invoice });
            setCompleting(false);
            toHeading();
            later(t('jobs.bill.done', { number: done.invoice.number }));
          }}>
          <InvoiceDate label={t('sales.date')} />
          {Array.from({ length: cards }, (_, i) => <TextField key={i} name={`codes.${i}`} label={t('jobs.bill.complete.code', { n: String(i + 1), of: String(cards) })} autoComplete="off" />)}
        </FormDialog>
      )}
      <ConfirmDialog open={dropping} onOpenChange={setDropping} messages={BILL_MESSAGES} title={t('jobs.bill.drop')} body={t('jobs.bill.drop.body')}
        action={t('jobs.bill.drop.submit')} keep done={t('jobs.bill.drop.done')} onConfirm={async () => { await drop.submit({ id }); onMark({ kind: 'dropped', at: Date.now() }); toHeading(); }} />
    </>
  );
}
