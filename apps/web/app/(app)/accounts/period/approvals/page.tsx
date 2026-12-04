'use client';
// Unlock approvals (RAD-168 on RAD-157's `period-unlock` approval routes, RAD-38; D-06): requests to move the period lock
// back or reopen a year, oldest first, for someone other than the asker holding books:unlock. A request shows what
// approving does, read from its version (the kind, the date the lock goes back to, the reason, and the lock now), and
// approves exactly that version or rejects it with a reason. The server refuses the asker, a request the lock moved past
// (`changed`), and anything the closes no longer allow; the screen only words those refusals.
import { financialYear, formatDate, formatMoment } from '@radcore/lib-common';
import { getPeriodContract, periodUnlockApproval } from '@radcore/lib-accounts/contract';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { t } from '../../../../../lib/i18n/index.ts';
import { ApprovalQueue, ApprovalReview } from '../../../approval-review.tsx';
import { PERIOD_MESSAGES, readUnlock } from '../years.ts';

type Pending = { id: string; recordId: string; requestedAt: string; requestedBy: { displayName: string | null } };
const who = (p: Pending['requestedBy']) => p.displayName ?? t('books.period.someone');

function Review({ request }: { request: Pending }) {
  return (
    <ApprovalReview approval={periodUnlockApproval} id={request.id} refresh={[getPeriodContract]} p="books.unlocks" who={who}
      messages={PERIOD_MESSAGES} focus mayApprove={(a) => readUnlock(a.version) !== null} refused={(e) => e}>
      {(a) => {
        const v = readUnlock(a.version);
        return v === null ? <p role="alert" className="kit-form-alert">{t('books.unlocks.unreadable')}</p> : (
          <dl className="admin-facts" aria-label={t('books.unlocks.figures')}>
            <dt>{t('books.unlocks.kind')}</dt>
            <dd>{v.kind === 'move_back' ? t('books.unlocks.kind.move_back') : t('books.unlocks.kind.reopen_year', { year: financialYear(v.through).label })}</dd>
            <dt>{t('books.unlocks.through')}</dt><dd>{formatDate(v.through)}</dd>
            <dt>{t('books.unlocks.now')}</dt><dd>{v.lockedThrough === null ? t('books.period.notLocked') : formatDate(v.lockedThrough)}</dd>
            <dt>{t('books.unlocks.reason')}</dt><dd>{v.reason}</dd>
          </dl>
        );
      }}
    </ApprovalReview>
  );
}

export default function UnlockApprovalsPage() {
  const mayDecide = useMe().permissions.includes('books:unlock');
  return (
    <>
      <h1>{t('books.unlocks.title')}</h1>
      <p>{t('books.unlocks.intro')}</p>
      {!mayDecide ? <p>{t('books.unlocks.none')}</p> : (
        <ApprovalQueue approval={periodUnlockApproval} p="books.unlocks" caption={t('books.unlocks.title')} empty={t('books.unlocks.empty')} who={who}
          label={(r, n) => t('books.unlocks.review.for', { n, who: who(r.requestedBy), when: formatMoment(r.requestedAt) })}>
          {(r) => <Review request={r} />}
        </ApprovalQueue>
      )}
    </>
  );
}
