'use client';
// Undo approvals for filed returns (RAD-169 on RAD-156's `gst-filing-undo` approval routes, RAD-38; D-06): requests
// oldest first, for someone other than the asker holding books:unlock. A request shows what approving does, read from its
// version, and approves exactly that version or rejects it with a reason. The server refuses the rest.
import { formatDate, formatMoment } from '@radcore/lib-common';
import { filingUndoApproval, listGstFilings } from '@radcore/lib-accounts/contract';
import { useEffect, useId, useRef, useState } from 'react';
import { useMe } from '../../../../../../components/shell/session-provider.tsx';
import { ReasonDialog } from '../../../../../../components/ui/dialog/reason-dialog.tsx';
import { DataTable, type Column } from '../../../../../../components/ui/table/data-table.tsx';
import { useApiList, useApiMutation, useApiQuery } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { ConfirmDialog } from '../../../../admin/shared.tsx';
import { readUndo, returnName, UNDO_MESSAGES } from '../filing-values.ts';

const { listPending, getApproval, decide } = filingUndoApproval;
type Pending = { id: string; requestedAt: string; requestedBy: { displayName: string | null } };
const who = (p: Pending['requestedBy']) => p.displayName ?? t('books.period.someone');

function Review({ request }: { request: Pending }) {
  const q = useApiQuery(getApproval, { id: request.id });
  const decided = useApiMutation(decide, { invalidates: [listPending, getApproval, listGstFilings] });
  const [acting, setActing] = useState<'approve' | 'reject' | null>(null);
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const approveButton = useRef<HTMLButtonElement>(null);
  // As the unlock approvals: a re-read can take Approve away, so focus goes to the heading, not the body.
  const close = (open: boolean) => {
    if (open) return;
    setActing(null);
    setTimeout(() => { if (approveButton.current?.isConnected !== true) heading.current?.focus(); }, 0);
  };
  const a = q.data;
  const v = a === undefined ? null : readUndo(a.version);
  const mayApprove = a !== undefined && v !== null && !a.changed;
  const hadApprove = useRef(false);
  useEffect(() => {
    if (hadApprove.current && !mayApprove) heading.current?.focus();
    hadApprove.current = mayApprove;
  }, [mayApprove]);
  if (q.error !== null) return <p role="alert" className="kit-form-alert">{t('error.title')}</p>;
  if (a === undefined) return <p>{t('loading')}</p>;
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>{t('gst.fil.request.heading', { who: who(a.requestedBy), when: formatMoment(a.requestedAt) })}</h2>
      {a.changed ? <p role="alert" className="kit-form-alert">{t('gst.fil.err.version_changed')}</p> : null}
      {v === null ? <p role="alert" className="kit-form-alert">{t('gst.fil.request.unreadable')}</p> : (
        <dl className="admin-facts" aria-label={t('gst.fil.request.facts')}>
          <dt>{t('gst.fil.return')}</dt><dd>{returnName(v.return)}</dd>
          <dt>{t('gst.month')}</dt><dd>{v.month.slice(0, 7)}</dd>
          <dt>{t('gst.fil.request.through')}</dt><dd>{v.through === null ? t('gst.fil.request.none') : formatDate(v.through)}</dd>
          <dt>{t('books.reason')}</dt><dd>{v.reason}</dd>
        </dl>
      )}
      {a.status !== 'pending' ? <p>{t(`books.unlocks.status.${a.status}`)}</p> : (
        <div className="kit-actions">
          {mayApprove ? (
            <button ref={approveButton} type="button" className="kit-button kit-button-primary" onClick={() => setActing('approve')}>
              {t('books.unlocks.approve')}
            </button>
          ) : null}
          <button type="button" className="kit-button" onClick={() => setActing('reject')}>{t('books.unlocks.reject')}</button>
        </div>
      )}
      <ConfirmDialog open={acting === 'approve'} onOpenChange={close} messages={UNDO_MESSAGES} title={t('gst.fil.approve.title')}
        body={t('gst.fil.approve.body')} action={t('books.unlocks.approve')} done={t('gst.fil.approved')}
        onConfirm={async () => {
          await decided.submit({ id: a.id, decision: 'approve', versionHash: a.versionHash }).catch((e: unknown) => { void q.refetch(); throw e; });
        }} />
      <ReasonDialog open={acting === 'reject'} onOpenChange={close} messages={UNDO_MESSAGES} title={t('books.unlocks.reject.title')}
        action={t('books.unlocks.reject')} done={t('books.unlocks.rejected')}
        onConfirm={async (reason) => { await decided.submit({ id: a.id, decision: 'reject', reason }); }} />
    </section>
  );
}

export default function FilingUndoApprovalsPage() {
  const mayDecide = useMe().permissions.includes('books:unlock');
  const list = useApiList(listPending, { filter: {} }, { enabled: mayDecide });
  const [open, setOpen] = useState<Pending | null>(null);
  const columns: Column<Pending>[] = [
    { id: 'when', header: t('books.unlocks.col.when'), cell: (r) => formatMoment(r.requestedAt) },
    { id: 'who', header: t('books.unlocks.col.who'), cell: (r) => who(r.requestedBy) },
    { id: 'review', header: t('books.unlocks.col.actions'), cell: (r) => (
      <button type="button" className="kit-button" aria-pressed={open?.id === r.id} onClick={() => setOpen(r)}
        // Numbered, since two requests by one person in one minute would otherwise share a name.
        aria-label={t('books.unlocks.review.for', { n: String(list.items.findIndex((x) => x.id === r.id) + 1), who: who(r.requestedBy),
          when: formatMoment(r.requestedAt) })}>{t('books.unlocks.review')}</button>
    ) },
  ];
  return (
    <>
      <h1>{t('gst.fil.approvals.title')}</h1>
      <p>{t('gst.fil.approvals.intro')}</p>
      {!mayDecide ? <p>{t('gst.fil.approvals.cannot')}</p> : (
        <>
          <DataTable caption={t('gst.fil.approvals.title')} columns={columns} rowKey={(r) => r.id} list={list} empty={t('gst.fil.approvals.empty')} />
          {open === null ? null : <Review key={open.id} request={open} />}
        </>
      )}
    </>
  );
}
