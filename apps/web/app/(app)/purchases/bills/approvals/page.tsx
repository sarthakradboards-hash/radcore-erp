'use client';
// Purchase bill approvals (RAD-143 on RAD-138's approval routes, RAD-38): bills with a line or charges past the tolerance, oldest
// first, for someone else holding bills:approve. A request shows what approving posts (the supplier's invoice, the totals, and the
// lines past the tolerance, read from the bill itself) and approves exactly the version shown, which posts it, or rejects it with
// a reason. Approve shows only once those figures are on screen (auditor-3 on #337). The server re-checks everything approving
// depends on; the screen only words its refusals.
import { purchaseBillApproval } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { t } from '../../../../../lib/i18n/index.ts';
import { ApprovalQueue } from '../../../approval-review.tsx';
import { who, href, Review } from './review.tsx';

export default function PurchaseBillApprovalsPage() {
  const { permissions } = useMe();
  const mayDecide = permissions.includes('bills:approve') && permissions.includes('cost:read');
  return (
    <>
      <h1>{t('purchases.bill.approvals.title')}</h1>
      <p>{t('purchases.bill.approvals.intro')}</p>
      {!mayDecide ? <p>{t(permissions.includes('bills:approve') ? 'purchases.costHidden' : 'purchases.bill.approvals.none')}</p> : (
        <ApprovalQueue approval={purchaseBillApproval} p="purchases.approvals" caption={t('purchases.bill.approvals.title')}
          empty={t('purchases.bill.approvals.empty')} who={who} label={(r) => t('purchases.bill.approvals.review.for', { who: who(r.requestedBy) })}
          doc={{ id: 'bill', header: t('purchases.bill.approvals.col.bill'), cell: (r) => <Link href={href(r.recordId)}>{t('purchases.bill.approvals.open')}</Link> }}>
          {(r) => <Review request={r} />}
        </ApprovalQueue>
      )}
    </>
  );
}
