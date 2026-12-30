'use client';
// Purchase order approvals (RAD-143 on RAD-136's approval routes, RAD-38): drafts placed above their placer's limit,
// oldest first, for someone else holding purchasing:approve. A request opens its PO and shows what approving places
// (the supplier and the total with GST, read from the PO itself), then approves exactly the version shown, which
// places it, or rejects it with a reason. The server refuses its own sender, an approver too new, a PO changed since it
// was asked, and anything approving re-checks (dates, tax, supplier, items); the screen only words those refusals.
import { purchaseOrderApproval } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { t } from '../../../../lib/i18n/index.ts';
import { ApprovalQueue } from '../../approval-review.tsx';
import { who, href, Review } from './review.tsx';

export default function PurchaseApprovalsPage() {
  const { permissions } = useMe();
  const mayDecide = permissions.includes('purchasing:approve') && permissions.includes('cost:read');
  return (
    <>
      <h1>{t('purchases.approvals.title')}</h1>
      <p>{t('purchases.approvals.intro')}</p>
      {!mayDecide ? <p>{t(permissions.includes('purchasing:approve') ? 'purchases.costHidden' : 'purchases.approvals.none')}</p> : (
        <ApprovalQueue approval={purchaseOrderApproval} p="purchases.approvals" caption={t('purchases.approvals.title')}
          empty={t('purchases.approvals.empty')} who={who} label={(r) => t('purchases.approvals.review.for', { who: who(r.requestedBy) })}
          doc={{ id: 'order', header: t('purchases.approvals.col.order'), cell: (r) => <Link href={href(r.recordId)}>{t('purchases.approvals.open')}</Link> }}>
          {(r) => <Review request={r} />}
        </ApprovalQueue>
      )}
    </>
  );
}
