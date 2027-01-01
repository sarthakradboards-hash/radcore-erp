'use client';
// Journal approvals (D-106 on the `manual-journal` approval routes): a person's manual journal, oldest first, for someone
// other than the asker holding journal:approve. What's shown is read from the approval's own version; Approve posts it.
import { formatMoment } from '@radcore/lib-common';
import { manualJournalApproval } from '@radcore/lib-accounts/contract';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { t } from '../../../../../lib/i18n/index.ts';
import { ApprovalQueue } from '../../../approval-review.tsx';
import { who, Review } from './review.tsx';

export default function JournalApprovalsPage() {
  const { permissions } = useMe();
  // Deciding needs the journal read too (the accounts' names).
  const mayDecide = permissions.includes('journal:approve') && permissions.includes('journal:read');
  return (
    <>
      <h1>{t('books.jv.approvals.title')}</h1>
      <p>{t('books.jv.approvals.intro')}</p>
      {!mayDecide ? <p>{t('books.jv.approvals.none')}</p> : (
        <ApprovalQueue approval={manualJournalApproval} p="books.jv.approvals" caption={t('books.jv.approvals.title')}
          empty={t('books.jv.approvals.empty')} who={who}
          label={(r, n) => t('books.jv.approvals.review.for', { n, who: who(r.requestedBy), when: formatMoment(r.requestedAt) })}>
          {(r) => <Review request={r} />}
        </ApprovalQueue>
      )}
    </>
  );
}
