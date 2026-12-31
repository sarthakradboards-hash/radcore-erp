'use client';
// A request to undo a filed return under review (RAD-272): its own page and Approvals both open it from here.
import { FailedNote } from '../../../../../../components/ui/page-state.tsx';
import { formatDate, formatMoment } from '@radcore/lib-common';
import { filingUndoApproval, listGstFilings } from '@radcore/lib-accounts/contract';
import { useContext, useEffect, useId, useRef, useState } from 'react';
import { ReasonDialog } from '../../../../../../components/ui/dialog/reason-dialog.tsx';
import { useApiQuery } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { ConfirmDialog } from '../../../../admin/shared.tsx';
import { DecidedContext, useDecide } from '../../../../approval-review.tsx';
import { readUndo, returnName, UNDO_MESSAGES } from '../filing-values.ts';
import { monthText } from '../../../../../../lib/month.ts';

export const { listPending } = filingUndoApproval;
const { getApproval } = filingUndoApproval;
export type Pending = { id: string; requestedAt: string; requestedBy: { displayName: string | null } };
export const who = (p: Pending['requestedBy']) => p.displayName ?? t('books.period.someone');

export function Review({ request }: { request: Pending }) {
  const say = useContext(DecidedContext);
  const q = useApiQuery(getApproval, { id: request.id });
  const decide = useDecide(filingUndoApproval, [listGstFilings]);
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
  if (q.error !== null) return <FailedNote error={q.error} retry={q.refetch} />;
  if (a === undefined) return <p>{t('loading')}</p>;
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>{t('gst.fil.request.heading', { who: who(a.requestedBy), when: formatMoment(a.requestedAt) })}</h2>
      {a.changed ? <p role="alert" className="kit-form-alert">{t('gst.fil.err.version_changed')}</p> : null}
      {v === null ? <p role="alert" className="kit-form-alert">{t('gst.fil.request.unreadable')}</p> : (
        <dl className="admin-facts" aria-label={t('gst.fil.request.facts')}>
          <dt>{t('gst.fil.return')}</dt><dd>{returnName(v.return)}</dd>
          <dt>{t('gst.month')}</dt><dd>{monthText(v.month)}</dd>
          <dt>{t('gst.fil.request.through')}</dt><dd>{v.through === null ? t('gst.fil.request.none') : formatDate(v.through)}</dd>
          <dt>{t('books.reason')}</dt><dd>{v.reason}</dd>
        </dl>
      )}
      {a.status !== 'pending' ? <p>{t(`books.unlocks.status.${a.status}`)}</p> : (
        <div className="kit-actions">
          <button type="button" className="kit-button" onClick={() => setActing('reject')}>{t('books.unlocks.reject')}</button>
          {mayApprove ? (
            <button ref={approveButton} type="button" className="kit-button kit-button-primary" onClick={() => setActing('approve')}>
              {t('books.unlocks.approve')}
            </button>
          ) : null}
        </div>
      )}
      <ConfirmDialog open={acting === 'approve'} onOpenChange={close} messages={UNDO_MESSAGES} title={t('gst.fil.approve.title')}
        body={t('gst.fil.approve.body')} action={t('books.unlocks.approve')} done={t('gst.fil.approved')}
        onConfirm={async () => {
          await decide({ id: a.id, decision: 'approve', versionHash: a.versionHash }).catch((e: unknown) => { void q.refetch(); throw e; });
          say(t('gst.fil.approved'));
        }} />
      <ReasonDialog open={acting === 'reject'} onOpenChange={close} messages={UNDO_MESSAGES} title={t('books.unlocks.reject.title')}
        action={t('books.unlocks.reject')} done={t('books.unlocks.rejected')}
        onConfirm={async (reason) => { await decide({ id: a.id, decision: 'reject', reason }); say(t('books.unlocks.rejected')); }} />
    </section>
  );
}
