'use client';
// A sales approval under review (RAD-272): its own page and Approvals both open it from here.
import { FailedNote } from '../../../../components/ui/page-state.tsx';
import { formatMoment, formatMoney, formatRate } from '@radcore/lib-common';
import { listAccounts } from '@radcore/lib-accounts/contract';
import {
  creditNoteApproval, unitSwapApproval, deliveryOverrideApproval, getCreditNote, getDelivery, getInvoice, getOrder, invoiceOverrideApproval, listCreditNotes, listDeliveries, listInvoices, listOrders, orderOverrideApproval,
} from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useContext, useId, useRef, useState } from 'react';
import { ReasonDialog } from '../../../../components/ui/dialog/reason-dialog.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { t } from '../../../../lib/i18n/index.ts';
import { ConfirmDialog } from '../../admin/shared.tsx';
import { DecidedContext, onScreen, useDecide, useFocusWhenGone } from '../../approval-review.tsx';
import { issueWords } from '../issue-words.ts';
import { costWords, type Row } from '../../approvals/about.tsx';
import { CreditLines, DeliveryLines, InvoiceLines, OrderLines } from '../../approvals/lines.tsx';
import { SALES_MESSAGES } from '../shared.tsx';
import { PlaceName } from '../deliveries/shared.tsx';

export const KINDS = [
  { key: 'order', waiting: 'overrideOrder', perm: 'sales:override', approval: orderOverrideApproval, href: (id: string) => `/sales/orders/${id}`,
    refresh: [getOrder, listOrders] },
  { key: 'delivery', waiting: 'overrideDelivery', perm: 'sales:override', approval: deliveryOverrideApproval, href: (id: string) => `/sales/deliveries/${id}`,
    refresh: [getDelivery, listDeliveries] },
  { key: 'invoice', waiting: 'overrideInvoice', perm: 'sales:override', approval: invoiceOverrideApproval, href: (id: string) => `/sales/invoices/${id}`,
    refresh: [getInvoice, listInvoices] },
  { key: 'credit', waiting: 'creditNote', perm: 'credit_notes:approve', approval: creditNoteApproval, href: (id: string) => `/sales/credit-notes/${id}`,
    refresh: [getCreditNote, listCreditNotes] },
  // Its record is the request itself, so its delivery is named by the version shown.
  { key: 'swap', waiting: 'unitSwap', perm: 'stock:approve', approval: unitSwapApproval, href: (id: string) => `/sales/deliveries/${id}`,
    refresh: [getDelivery] },
] as const;
export type Kind = (typeof KINDS)[number];
export type Pending = Row;

const CODES = ['own_request', 'approver_too_new', 'version_changed', 'not_pending', 'credit_not_posted', 'not_a_rejects_place'] as const;
const SWAP = ['swap_not_invoiced', 'not_on_source', 'swap_unit_unavailable', 'chassis_required'] as const;
const MESSAGES = { ...SALES_MESSAGES, ...Object.fromEntries(CODES.map((c) => [c, t(`sales.approvals.err.${c}`)])) };
// A swap's own words: a credit note is refused with the same codes in other words.
const SWAP_MESSAGES = { ...MESSAGES, ...Object.fromEntries(SWAP.map((c) => [c, t(`sales.swap.err.${c}`)])) };
/** Who sent it, by name; never the raw id. */
export const who = (p: Pending['requestedBy']) => p.displayName ?? t('admin.audit.unknown');

/** What approving a credit note does with money: its total, the counter refund it pays and from which account, and whether it is late
 * (past section 34's limit, so the GST on it is borne). Read from the note itself, since approving posts it. */
function CreditFigures({ id }: { id: string }) {
  const q = useApiQuery(getCreditNote, { id });
  const note = q.data;
  const accounts = useApiQuery(listAccounts, {}).data?.items;
  if (q.error !== null) return <p role="alert" className="kit-form-alert">{t('books.pay.approvals.unreadable')}</p>;
  if (note === undefined) return <p>{t('loading')}</p>;
  const refund = note.refund;
  const account = refund === null ? undefined : accounts?.find((a) => a.id === refund.accountId)?.name;
  return (
    <dl className="admin-facts" aria-label={t('sales.approvals.credit.figures')}>
      <dt>{t('sales.approvals.credit.total')}</dt><dd>{formatMoney(note.total)}</dd>
      <dt>{t('sales.approvals.credit.refund.label')}</dt>
      <dd>{refund === null ? t('sales.approvals.credit.refund.none')
        : account === undefined ? formatMoney(refund.amount) : t('sales.approvals.credit.refund', { amount: formatMoney(refund.amount), account })}</dd>
      {note.locationId === null ? null : <><dt>{t('sales.credit.goodsBackTo')}</dt><dd><PlaceName id={note.locationId} /></dd></>}
      {note.late ? <><dt>{t('sales.approvals.credit.late')}</dt><dd>{t('sales.approvals.credit.late.yes')}</dd></> : null}
    </dl>
  );
}

type Version = {
  issues?: { code: string; line?: number }[];
  figures?: { lines?: { listRate?: string | null; listTaxInclusive?: boolean | null }[] };
} | null;

/** An override: its lines with what is wrong at each, then what is wrong with the whole. The issues are the version's (the
 * server sends each with its own code). A person who can't read the document gets every issue in the list instead. */
function Override({ kind, id, version, changed, blocked, noCredit, costs }: {
  costs: readonly string[]; kind: 'order' | 'delivery' | 'invoice'; id: string; version: unknown; changed: boolean; blocked: boolean;
  /** The customer has none, so over the limit is said as that (K7). */
  noCredit: boolean }) {
  const headingId = useId();
  const v = version as Version;
  const issues = v?.issues ?? [];
  const read = useApiQuery(kind === 'order' ? getOrder : kind === 'invoice' ? getInvoice : getDelivery, { id });
  // Reasons name lines by place: beside them only while the document is still the one asked about.
  const atLines = kind !== 'delivery' && !changed && onScreen(read);
  const seesPrices = useMe().permissions.includes('prices:read');
  const notes = new Map<number, string[]>();
  for (const i of atLines ? issues : []) {
    if (i.line === undefined) continue;
    const list = v?.figures?.lines?.[i.line];
    const price = !seesPrices || list?.listRate == null ? [] : [t(list.listTaxInclusive === true ? 'approvals.lines.listGst' : 'approvals.lines.list', { price: formatRate(list.listRate) })];
    notes.set(i.line, [...(notes.get(i.line)?.filter((n) => !price.includes(n)) ?? []), issueWords(i.code), ...price]);
  }
  const rest = issues.filter((i) => !atLines || i.line === undefined);
  const Lines = kind === 'order' ? OrderLines : kind === 'invoice' ? InvoiceLines : DeliveryLines;
  return (
    <>
      <Lines id={id} notes={notes} />
      {costs.map((c) => <p key={c}>{c}</p>)}
      {blocked || (rest.length === 0 && issues.length > 0) ? null : (
        <section aria-labelledby={headingId}>
          <h3 id={headingId}>{t('sales.approvals.issues')}</h3>
          {rest.length === 0 ? <p>{t('sales.approvals.issues.none')}</p> : <ul>{rest.map((i, n) => <li key={n}>{issueWords(i.code === 'over_limit' && noCredit ? 'no_credit' : i.code)}</li>)}</ul>}
        </section>
      )}
    </>
  );
}

export function Review({ kind, request }: { kind: Kind; request: Pending }) {
  const { getApproval } = kind.approval;
  const say = useContext(DecidedContext);
  const q = useApiQuery(getApproval, { id: request.id });
  const decide = useDecide(kind.approval, kind.refresh);
  const heading = useRef<HTMLHeadingElement>(null);
  const [acting, setActing] = useState<'approve' | 'reject' | null>(null);
  // The button that opened the dialog can be gone by now (decided elsewhere): the keyboard goes to the heading, not the body.
  const close = (open: boolean) => {
    if (open) return;
    setActing(null);
    setTimeout(() => { if (document.activeElement === document.body) heading.current?.focus(); }, 50);
  };
  const a = q.data;
  const credit = kind.key === 'credit';
  const swap = kind.key === 'swap' ? a?.version as { deliveryId: string; serialOut: string; serialIn: string; reason: string } | undefined : undefined;
  const words = kind.key === 'credit' ? 'credit' : kind.key === 'swap' ? 'swap' : 'override';
  const headingId = useId();
  // Nothing is approved unseen: Approve waits for the document whose lines and figures show here, and one that can't be
  // opened can still be rejected. Each kind's first refresh is that read; a swap shows what came with the request, and its
  // record is the request itself, so there is no document to read.
  const doc = useApiQuery(kind.refresh[0], { id: request.recordId }, { enabled: kind.key !== 'swap' });
  const unread = kind.key !== 'swap' && !onScreen(doc);
  useFocusWhenGone(a !== undefined && !a.changed && a.blocked === null && !unread, heading);
  if (q.error !== null) return <FailedNote error={q.error} retry={q.refetch} />;
  if (a === undefined) return <p>{t('loading')}</p>;
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>{t('sales.approvals.heading', { who: who(a.requestedBy), when: formatMoment(a.requestedAt) })}</h2>
      <p><Link href={kind.href(swap?.deliveryId ?? a.recordId)}>{kind.key === 'order' && request.about?.ref != null ? t('sales.approvals.open.job', { ref: request.about.ref })
        : t('sales.approvals.open.doc', { doc: t(`sales.approvals.doc.${kind.key}`) })}</Link></p>
      {a.changed ? <p role="alert" className="kit-form-alert">{t('sales.approvals.changed')}</p> : null}
      {a.blocked === null ? null : <p role="alert" className="kit-form-alert">{a.blocked}</p>}
      {credit ? <><p>{t('sales.approvals.credit.note')}</p><CreditFigures id={a.recordId} /><CreditLines id={a.recordId} /></>
        : kind.key !== 'swap' ? <Override kind={kind.key as 'order' | 'delivery' | 'invoice'} id={a.recordId} version={a.version} changed={a.changed} blocked={a.blocked !== null} noCredit={request.about?.why?.some((w) => w.code === 'no_credit') === true} costs={costWords(request.about?.why ?? [])} />
        : swap == null ? null : (
          <dl className="admin-facts">
            <dt>{t('sales.approvals.swap.wrong')}</dt><dd>{swap.serialOut}</dd>
            <dt>{t('sales.approvals.swap.right')}</dt><dd>{swap.serialIn}</dd>
            <dt>{t('sales.reason')}</dt><dd>{swap.reason}</dd>
          </dl>
        )}
      {a.status !== 'pending' ? <p>{t(`sales.approvals.status.${a.status}`)}</p> : (
        <div className="kit-actions">
          <button type="button" className="kit-button" onClick={() => setActing('reject')}>{t('sales.approvals.reject')}</button>
          {a.changed || a.blocked !== null || unread ? null : (
            <button type="button" className="kit-button kit-button-primary" onClick={() => setActing('approve')}>{t(words === 'credit' ? 'sales.approvals.approve.post' : 'sales.approvals.approve')}</button>
          )}
        </div>
      )}
      <ConfirmDialog open={acting === 'approve'} onOpenChange={close} messages={kind.key === 'swap' ? SWAP_MESSAGES : MESSAGES}
        title={t(`sales.approvals.approve.${words}.title`)}
        body={t(`sales.approvals.approve.${words}.body`)} action={t(words === 'credit' ? 'sales.approvals.approve.post' : 'sales.approvals.approve')}
        done={t('sales.approvals.approved')}
        onConfirm={async () => { await decide({ id: a.id, decision: 'approve', versionHash: a.versionHash }); say(t('sales.approvals.approved')); }} />
      <ReasonDialog open={acting === 'reject'} onOpenChange={close} messages={kind.key === 'swap' ? SWAP_MESSAGES : MESSAGES}
        title={t('sales.approvals.reject.title')} action={t('sales.approvals.reject')} done={t('sales.approvals.rejected')}
        onConfirm={async (reason) => { await decide({ id: a.id, decision: 'reject', reason }); say(t('sales.approvals.rejected')); }} />
    </section>
  );
}
