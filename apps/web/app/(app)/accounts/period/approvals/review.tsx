'use client';
// An unlock request under review (RAD-272): its own page and Approvals both open it from here.
import { financialYear, formatDate } from '@radcore/lib-common';
import { getPeriodContract, periodUnlockApproval } from '@radcore/lib-accounts/contract';
import { t } from '../../../../../lib/i18n/index.ts';
import { ApprovalReview } from '../../../approval-review.tsx';
import { PERIOD_MESSAGES, readUnlock } from '../years.ts';

type Pending = { id: string; recordId: string; requestedAt: string; requestedBy: { displayName: string | null } };
export const who = (p: Pending['requestedBy']) => p.displayName ?? t('books.period.someone');

export function Review({ request }: { request: Pending }) {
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
