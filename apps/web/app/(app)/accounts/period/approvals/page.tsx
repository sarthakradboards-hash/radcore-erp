'use client';
// Unlock approvals (RAD-168 on RAD-157's `period-unlock` approval routes, RAD-38; D-06): requests to move the period lock
// back or reopen a year, oldest first, for someone other than the asker holding books:unlock. A request shows what
// approving does, read from its version (the kind, the date the lock goes back to, the reason, and the lock now), and
// approves exactly that version or rejects it with a reason. The server refuses the asker, a request the lock moved past
// (`changed`), and anything the closes no longer allow; the screen only words those refusals.
import { formatMoment } from '@radcore/lib-common';
import { periodUnlockApproval } from '@radcore/lib-accounts/contract';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { t } from '../../../../../lib/i18n/index.ts';
import { ApprovalQueue } from '../../../approval-review.tsx';
import { who, Review } from './review.tsx';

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
