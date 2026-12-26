'use client';
// Purchase order approvals (RAD-143 on RAD-136's approval routes, RAD-38): drafts placed above their placer's limit,
// oldest first, for someone else holding purchasing:approve. A request opens its PO and shows what approving places
// (the supplier and the total with GST, read from the PO itself), then approves exactly the version shown, which
// places it, or rejects it with a reason. The server refuses its own sender, an approver too new, a PO changed since it
// was asked, and anything approving re-checks (dates, tax, supplier, items); the screen only words those refusals.
import { getPurchaseOrder, listPurchaseOrders, purchaseOrderApproval } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ApprovalQueue, ApprovalReview } from '../../approval-review.tsx';
import { PURCHASE_MESSAGES, showCost } from '../shared.tsx';

type Pending = { id: string; recordId: string; requestedAt: string; requestedBy: { displayName: string | null } };
/** Who asked, by name; never the raw id. */
const who = (p: Pending['requestedBy']) => p.displayName ?? t('purchases.approvals.someone');
const href = (id: string) => `/purchases/orders/${id}`;

/** What approving places: the supplier and the total with GST, from the PO as it is now. */
function Figures({ id }: { id: string }) {
  const q = useApiQuery(getPurchaseOrder, { id });
  const po = q.data;
  // A PO that can't be read (an error, or an approver without purchasing:read) says so, never shows nothing (auditor-3 on #337).
  if (q.error !== null) return <p role="alert" className="kit-form-alert">{t('purchases.approvals.cannotRead')}</p>;
  if (po === undefined) return <p>{t('loading')}</p>;
  return (
    <dl className="admin-facts" aria-label={t('purchases.approvals.figures')}>
      <dt>{t('purchases.approvals.supplier')}</dt><dd>{po.supplierName}</dd>
      <dt>{t('purchases.approvals.total')}</dt><dd>{po.amounts.total === null ? t('purchases.none') : showCost(po.amounts.total)}</dd>
    </dl>
  );
}

function Review({ request }: { request: Pending }) {
  // Approve only once the figures it places are on screen: a PO that can't be read can still be rejected (auditor-3 on #337).
  const shown = useApiQuery(getPurchaseOrder, { id: request.recordId }).data !== undefined;
  return (
    <ApprovalReview approval={purchaseOrderApproval} id={request.id} refresh={[getPurchaseOrder, listPurchaseOrders]} p="purchases.approvals"
      who={who} messages={PURCHASE_MESSAGES} link={(id) => <Link href={href(id)}>{t('purchases.approvals.open')}</Link>} mayApprove={() => shown}>
      {(a) => <Figures id={a.recordId} />}
    </ApprovalReview>
  );
}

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
