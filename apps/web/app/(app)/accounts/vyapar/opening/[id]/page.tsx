'use client';
// One opening-balances document (RAD-170 on RAD-162's #553; ADR-009 §14, RAD-38): its header and lines under
// reports:read, and, while it waits, its approval under migration:approve by someone other than its maker. Values are
// costs: masked without cost:read, and then Approve isn't offered (the server refuses cost_hidden). Its lines can't
// change after the import, so what's shown is what's approved. Approving posts it; rejecting, with a reason, ends it.
import { HomeLink, PageState } from '../../../../../../components/ui/page-state.tsx';
import { asQuantity, dec, formatDate, formatMoment, formatMoney } from '@radcore/lib-common';
import {
  getOpeningBalance, listOpeningBalanceAccounts, listOpeningBalanceLines, listOpeningBalances, openingBalancesApproval,
} from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../../../components/shell/session-provider.tsx';
import { ReasonDialog } from '../../../../../../components/ui/dialog/reason-dialog.tsx';
import { Missing } from '../../../../../../components/ui/record/record.tsx';
import { DataTable, type Column } from '../../../../../../components/ui/table/data-table.tsx';
import { useApiList, useApiMutation, useApiQuery } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { ConfirmDialog } from '../../../../admin/shared.tsx';
import { Value } from '../../../../stock/shared.tsx';
import { DECIDE_MESSAGES, equityText, mayApprove, openingKind, openingStatus, unitsText } from '../opening-values.ts';
import { dated } from '../../../../../../components/ui/dated.tsx';

const { listPending, getApproval, decide } = openingBalancesApproval;
type Line = z.output<typeof listOpeningBalanceLines.output>['items'][number];
type Account = z.output<typeof listOpeningBalanceAccounts.output>['items'][number];

const columns: Column<Line>[] = [
  { id: 'line', header: t('books.opening.line.n'), numeric: true, cell: (l) => String(l.lineNo) },
  { id: 'item', header: t('books.opening.line.item'), cell: (l) => t('books.opening.line.named', { code: l.sku, name: l.itemName }) },
  { id: 'place', header: t('books.opening.line.place'), cell: (l) => t('books.opening.line.named', { code: l.placeCode, name: l.placeName }) },
  { id: 'qty', header: t('books.opening.line.qty'), numeric: true, cell: (l) => asQuantity(l.qty) },
  { id: 'value', header: t('books.opening.line.value'), numeric: true, cell: (l) => <Value x={l.value} /> },
  { id: 'units', header: t('books.opening.line.units'), cell: (l) => unitsText(l.units) },
];

const accountColumns: Column<Account>[] = [
  { id: 'line', header: t('books.opening.line.n'), numeric: true, cell: (l) => String(l.lineNo) },
  { id: 'account', header: t('books.opening.account'), cell: (l) => (l.code === null ? l.name : t('books.opening.line.named', { code: l.code, name: l.name })) },
  { id: 'debit', header: t('books.opening.debit'), numeric: true, cell: (l) => (dec(l.debit).isZero() ? '' : formatMoney(l.debit)) },
  { id: 'credit', header: t('books.opening.credit'), numeric: true, cell: (l) => (dec(l.credit).isZero() ? '' : formatMoney(l.credit)) },
];

/** The decision on the waiting request for this document: found among the pending ones (one per kind at most). Stock's
 * values are costs, so approving it needs cost:read; account balances hold none. */
function Decide({ recordId, linesRead, needsCosts, onGone }: { recordId: string; linesRead: boolean; needsCosts: boolean; onGone: () => void }) {
  const hasCosts = useMe().permissions.includes('cost:read');
  const seesCosts = !needsCosts || hasCosts;
  const pending = useApiList(listPending, { filter: {} });
  const found = pending.items.find((r) => r.recordId === recordId);
  const q = useApiQuery(getApproval, { id: found?.id ?? '' }, { enabled: found !== undefined });
  const decided = useApiMutation(decide, { invalidates: [listPending, getApproval, getOpeningBalance, listOpeningBalances] });
  const [acting, setActing] = useState<'approve' | 'reject' | null>(null);
  const approveButton = useRef<HTMLButtonElement>(null);
  const rejectButton = useRef<HTMLButtonElement>(null);
  const a = found === undefined ? undefined : q.data;
  const approvable = a !== undefined && mayApprove({ pending: a.status === 'pending', changed: a.changed, linesRead, seesCosts });
  // A decision, or a refresh, can take the buttons away, so focus goes to the document's heading, not the body.
  const had = useRef(false);
  useEffect(() => {
    if (had.current && !approvable) onGone();
    had.current = approvable;
  }, [approvable, onGone]);
  // The dialog hands focus back to the button that opened it. Only if that button has gone (a decision took it away, or
  // the request changed) does the document's heading take it, so cancelling Reject, with no Approve beside it, stays put.
  const closing = (which: 'approve' | 'reject') => (open: boolean) => {
    if (open) return;
    setActing(null);
    const opener = which === 'approve' ? approveButton : rejectButton;
    setTimeout(() => { if (opener.current?.isConnected !== true) onGone(); }, 0);
  };
  if (pending.error !== null || q.error !== null) {
    return (
      <div role="alert" className="kit-form-alert">
        {t('books.opening.approval.unread')}{' '}
        <button type="button" className="kit-button" onClick={() => { pending.refetch(); if (found !== undefined) void q.refetch(); }}>{t('error.retry')}</button>
      </div>
    );
  }
  if (a === undefined) return <p>{pending.isPending || found !== undefined ? t('loading') : t('books.opening.approval.missing')}</p>;
  return (
    <>
      {a.changed ? <p role="alert" className="kit-form-alert">{t('books.opening.approval.changed')}</p> : null}
      {seesCosts ? null : <p>{t('books.opening.approval.noCost')}</p>}
      <div className="kit-actions">
        {approvable
          ? <button ref={approveButton} type="button" className="kit-button kit-button-primary" onClick={() => setActing('approve')}>{t('books.opening.approve')}</button>
          : null}
        <button ref={rejectButton} type="button" className="kit-button" onClick={() => setActing('reject')}>{t('books.opening.reject')}</button>
      </div>
      <ConfirmDialog open={acting === 'approve'} onOpenChange={closing('approve')} messages={DECIDE_MESSAGES} title={t('books.opening.approve.title')}
        body={t('books.opening.approve.body')} action={t('books.opening.approve')} done={t('books.opening.approved')}
        onConfirm={async () => {
          // A refusal re-reads the request, so Approve follows what changed.
          await decided.submit({ id: a.id, decision: 'approve', versionHash: a.versionHash })
            .catch((e: unknown) => { void q.refetch(); throw e; });
        }} />
      <ReasonDialog open={acting === 'reject'} onOpenChange={closing('reject')} messages={DECIDE_MESSAGES} title={t('books.opening.reject.title')}
        description={t('books.opening.reject.body')} action={t('books.opening.reject')} done={t('books.opening.rejected')}
        onConfirm={async (reason) => { await decided.submit({ id: a.id, decision: 'reject', reason }); }} />
    </>
  );
}

export default function OpeningBalancePage() {
  const { id } = useParams<{ id: string }>();
  const { permissions } = useMe();
  const mayRead = permissions.includes('reports:read');
  const q = useApiQuery(getOpeningBalance, { id }, { enabled: mayRead });
  const kind = q.data?.kind;
  const lines = useApiList(listOpeningBalanceLines, { id, filter: {} }, { enabled: mayRead && kind === 'stock' });
  const accounts = useApiList(listOpeningBalanceAccounts, { id, filter: {} }, { enabled: mayRead && kind === 'balances' });
  const shown = kind === 'balances' ? accounts : lines;
  const heading = useRef<HTMLHeadingElement>(null);
  const [toHeading] = useState(() => () => { setTimeout(() => heading.current?.focus(), 0); });
  const headingId = useId();
  // A decision can redraw the page and take its dialog with it before the dialog hands focus on, so the heading takes it.
  const status = q.data?.status;
  const wasWaiting = useRef(false);
  useEffect(() => {
    if (wasWaiting.current && status !== 'draft') toHeading();
    wasWaiting.current = status === 'draft';
  }, [status, toHeading]);
  const back = <p><Link href="/accounts/vyapar/opening">{t('books.opening.back')}</Link></p>;
  const d = q.data;
  if (!mayRead) return <PageState title={t('state.noAccess')} action={<HomeLink />}><p>{t('books.opening.none')}</p></PageState>;
  if (q.error !== null) return <Missing back={back} text={t('books.opening.missing')} error={q.error} retry={q.refetch} />;
  if (d === undefined) return <p>{t('loading')}</p>;
  const who = (p: { displayName: string | null }) => p.displayName ?? t('books.unknown');
  return (
    <>
      <h1 id={headingId} ref={heading} tabIndex={-1}>
        {d.number === null ? openingKind(d.kind) : t('books.opening.numbered', { kind: openingKind(d.kind), number: d.number })}
      </h1>
      <dl className="admin-facts" aria-labelledby={headingId}>
        <dt>{t('books.opening.col.status')}</dt><dd>{openingStatus(d.status)}</dd>
        <dt>{t('books.opening.col.date')}</dt><dd className="kit-date">{formatDate(d.businessDate)}</dd>
        <dt>{t('books.opening.col.lines')}</dt><dd>{d.lines}</dd>
        {d.kind === 'stock' ? <><dt>{t('books.opening.col.value')}</dt><dd><Value x={d.totals.value} /></dd></> : (
          <>
            <dt>{t('books.opening.debits')}</dt><dd>{d.totals.debit === null ? '' : formatMoney(d.totals.debit)}</dd>
            <dt>{t('books.opening.credits')}</dt><dd>{d.totals.credit === null ? '' : formatMoney(d.totals.credit)}</dd>
            <dt>{t('books.opening.equity')}</dt><dd>{equityText(d.totals.equity)}</dd>
          </>
        )}
        <dt>{t('books.opening.col.committed')}</dt><dd>{dated(t('books.opening.by', { who: who(d.committedBy), when: formatMoment(d.committedAt) }))}</dd>
        {d.decidedBy === null || d.decidedAt === null ? null : (
          <><dt>{t('books.opening.decided')}</dt><dd>{dated(t('books.opening.by', { who: who(d.decidedBy), when: formatMoment(d.decidedAt) }))}</dd></>
        )}
        {d.reason === null ? null : <><dt>{t('books.opening.reason')}</dt><dd>{d.reason}</dd></>}
      </dl>
      {d.status !== 'draft' ? null : !permissions.includes('migration:approve') ? <p>{t('books.opening.approval.waiting')}</p>
        : <Decide recordId={d.id} linesRead={!shown.isPending && shown.error === null} needsCosts={d.kind === 'stock'} onGone={toHeading} />}
      {d.kind === 'balances'
        ? <DataTable caption={t('books.opening.lines')} columns={accountColumns} rowKey={(l) => String(l.lineNo)} list={accounts} empty={t('books.opening.lines.empty')} />
        : <DataTable caption={t('books.opening.lines')} columns={columns} rowKey={(l) => String(l.lineNo)} list={lines} empty={t('books.opening.lines.empty')} />}
    </>
  );
}
