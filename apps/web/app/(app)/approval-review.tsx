'use client';
// One approval request under review (RAD-38, RAD-177): who asked and when, the screen's own figures, and Approve (exactly
// the version shown) or Reject with a reason. The server refuses its own sender, an approver too new, a record changed
// since it was asked, and anything approving re-checks; the screen only words those refusals.
import { FailedNote } from '../../components/ui/page-state.tsx';
import { formatMoment, type Contract } from '@radcore/lib-common';
import type { approvalContracts } from '@radcore/lib-platform/contract';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, Fragment, useContext, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { z } from 'zod';
import { ReasonDialog } from '../../components/ui/dialog/reason-dialog.tsx';
import { DataTable, type Column } from '../../components/ui/table/data-table.tsx';
import { keyOf, useApiList, useApiMutation, useApiQuery } from '../../lib/api/query.ts';
import { ApiError } from '../../lib/api-client.ts';
import { t } from '../../lib/i18n/index.ts';
import { ConfirmDialog } from './admin/shared.tsx';

type Approval = ReturnType<typeof approvalContracts<string>>;
type Request = z.output<Approval['getApproval']['output']>;
type Pending = { id: string; recordId: string; requestedAt: string; requestedBy: Request['requestedBy']; about?: { name?: string | null | undefined; date?: string | null | undefined; amount?: string | null | undefined; note?: string | null | undefined } | null };
type Prefix = 'hr.payApprovals' | 'stock.approvals' | 'purchases.approvals' | 'books.unlocks' | 'books.expense.approvals' | 'books.pay.approvals' | 'books.jv.approvals';

/** Decides a request, for every kind's review. When someone else got there first, the request and its queue are read again,
 *  so it leaves its list without a reload (RAD-272); the refusal still reaches the dialog. */
export function useDecide(approval: Approval, refresh: readonly Contract[]) {
  const reads = [approval.listPending, approval.countPending, approval.getApproval];
  const { submit } = useApiMutation(approval.decide, { invalidates: [...reads, ...refresh] });
  const client = useQueryClient();
  return (input: Parameters<typeof submit>[0]) => submit(input).catch((e: unknown) => {
    if (e instanceof ApiError && e.code === 'not_pending') for (const r of reads) void client.invalidateQueries({ queryKey: keyOf(r) });
    throw e;
  });
}

/** A record read beside its request is on screen only while its last read worked: a failed re-read keeps the old data but
 *  swaps the figures for the refusal, so Approve goes with them (RAD-272). */
export const onScreen = (read: { data: unknown; error: unknown }) => read.data !== undefined && read.error === null;

/** When a re-read takes Approve away, the keyboard goes to the request's heading, not the body (e2e-playwright on #437). A
 *  WebKit mouse click never focuses the button, so this doesn't ask what had focus. */
export function useFocusWhenGone(may: boolean, heading: RefObject<HTMLHeadingElement | null>, on = true) {
  const had = useRef(false);
  useEffect(() => {
    if (on && had.current && !may) heading.current?.focus();
    had.current = may;
  }, [on, may, heading]);
}

/** Told the announcement's words once a decision is saved, for a page that also keeps them on screen (RAD-272). */
export const DecidedContext = createContext<(said: string) => void>(() => {});

export function ApprovalReview({ approval, id, refresh, p, ap = p, who, messages, link, h3, focus, mayApprove, hideActions, refused, children }: {
  approval: Approval; id: string; refresh: readonly Contract[];
  /** Where the screen's words are; `ap` for Approve's, when they differ. */
  p: Prefix | 'admin.approvals'; ap?: Prefix | 'admin.approvals' | 'purchases.bill.approvals' | 'hr.payApprovals.month';
  who: (by: Request['requestedBy']) => string; messages: Partial<Record<string, string>>;
  link?: (recordId: string) => ReactNode; h3?: boolean;
  /** Focus goes to the heading when a re-read takes Approve away (e2e-playwright on #437, e2e-2 on #439). */
  focus?: boolean;
  /** Approve is offered only for figures on screen, and only while they're still the ones asked. */
  mayApprove?: (a: Request) => boolean; hideActions?: boolean;
  /** Given, a refused approval re-reads the request, so the figures and Approve follow what changed (e2e-playwright on #428). */
  refused?: (e: unknown) => unknown;
  children?: (a: Request) => ReactNode;
}) {
  const say = useContext(DecidedContext);
  const q = useApiQuery(approval.getApproval, { id });
  const decide = useDecide(approval, refresh);
  const [acting, setActing] = useState<'approve' | 'reject' | null>(null);
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const close = (open: boolean) => {
    if (open) return;
    setActing(null);
    // The button that opened the dialog can be gone by now (decided elsewhere, a changed record): the keyboard goes to the
    // heading, but only from the body, never from a button the person has already reached (e2e on #873).
    setTimeout(() => { if (document.activeElement === document.body) heading.current?.focus(); }, 50);
  };
  const a = q.data;
  const may = a !== undefined && !a.changed && a.blocked === null && hideActions !== true && (mayApprove?.(a) ?? true);
  useFocusWhenGone(may, heading, focus === true);
  if (q.error !== null) return <FailedNote error={q.error} retry={q.refetch} />;
  if (a === undefined) return <p>{t('loading')}</p>;
  const H = h3 === true ? 'h3' : 'h2';
  return (
    <section aria-labelledby={headingId}>
      <H id={headingId} ref={heading} tabIndex={-1}>
        {t(p === 'admin.approvals' ? 'admin.approvals.review' : `${p}.heading`, { who: who(a.requestedBy), when: formatMoment(a.requestedAt) })}
      </H>
      {link === undefined ? null : <p>{link(a.recordId)}</p>}
      {a.changed ? <p role="alert" className="kit-form-alert">{t(`${p}.changed`)}</p> : null}
      {a.blocked === null ? null : <p role="alert" className="kit-form-alert">{a.blocked}</p>}
      {children?.(a)}
      {a.status !== 'pending' ? <p>{t(`${p}.status.${a.status}`)}</p> : hideActions === true ? null : (
        <div className="kit-actions">
          <button type="button" className="kit-button" onClick={() => setActing('reject')}>{t(`${p}.reject`)}</button>
          {may ? (
            <button type="button" className="kit-button kit-button-primary" onClick={() => setActing('approve')}>{t(`${ap}.approve`)}</button>
          ) : null}
        </div>
      )}
      <ConfirmDialog open={acting === 'approve'} onOpenChange={close} messages={messages} title={t(`${ap}.approve.title`)}
        body={t(`${ap}.approve.body`)} action={t(`${ap}.approve`)} done={t(`${ap}.approved`)}
        onConfirm={async () => {
          await decide({ id: a.id, decision: 'approve', versionHash: a.versionHash })
            .catch((e: unknown) => { if (refused === undefined) throw e; void q.refetch(); throw refused(e); });
          say(t(`${ap}.approved`));
        }} />
      <ReasonDialog open={acting === 'reject'} onOpenChange={close} messages={messages} title={t(`${p}.reject.title`)}
        action={t(`${p}.reject`)} done={t(`${p}.rejected`)}
        onConfirm={async (reason) => { await decide({ id: a.id, decision: 'reject', reason }); say(t(`${p}.rejected`)); }} />
    </section>
  );
}

/** The requests waiting, oldest first: when, who, and a button that opens one below the table. */
export function ApprovalQueue({ approval, p, caption, empty, who, doc, label, children }: {
  approval: Approval; p: Prefix; caption: string; empty: string; who: (by: Pending['requestedBy']) => string;
  doc?: Column<Pending>;
  /** The review button's name; `n` numbers it, since two requests by one person in one minute would otherwise share one. */
  label: (r: Pending, n: string) => string;
  children: (r: Pending) => ReactNode;
}) {
  const list = useApiList(approval.listPending, { filter: {} });
  const [open, setOpen] = useState<Pending | null>(null);
  const columns: Column<Pending>[] = [
    ...(doc === undefined ? [] : [doc]),
    { id: 'when', header: t(`${p}.col.when`), cell: (r) => formatMoment(r.requestedAt) },
    { id: 'who', header: t(`${p}.col.who`), cell: (r) => who(r.requestedBy) },
    { id: 'review', header: t(`${p}.col.actions`), cell: (r) => (
      <button type="button" className="kit-button" aria-pressed={open?.id === r.id} onClick={() => setOpen(r)}
        aria-label={label(r, String(list.items.findIndex((x) => x.id === r.id) + 1))}>{t(`${p}.review`)}</button>
    ) },
  ];
  return (
    <>
      <DataTable caption={caption} columns={columns} rowKey={(r) => r.id} list={list} empty={empty} />
      {open === null ? null : <Fragment key={open.id}>{children(open)}</Fragment>}
    </>
  );
}
