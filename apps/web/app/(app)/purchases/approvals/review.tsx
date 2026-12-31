'use client';
// A purchase order under review (RAD-272): its own page and Approvals both open it from here.
import { getPurchaseOrder, listPurchaseOrders, purchaseOrderApproval } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ApprovalReview, onScreen } from '../../approval-review.tsx';
import { PURCHASE_MESSAGES, showCost } from '../shared.tsx';
import { PurchaseOrderLines } from '../../approvals/lines.tsx';

type Pending = { id: string; recordId: string; requestedAt: string; requestedBy: { displayName: string | null } };
/** Who asked, by name; never the raw id. */
export const who = (p: Pending['requestedBy']) => p.displayName ?? t('purchases.approvals.someone');
export const href = (id: string) => `/purchases/orders/${id}`;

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

export function Review({ request }: { request: Pending }) {
  // Approve only once the figures it places are on screen: a PO that can't be read can still be rejected (auditor-3 on #337).
  const shown = onScreen(useApiQuery(getPurchaseOrder, { id: request.recordId }));
  return (
    <ApprovalReview approval={purchaseOrderApproval} id={request.id} refresh={[getPurchaseOrder, listPurchaseOrders]} p="purchases.approvals"
      who={who} messages={PURCHASE_MESSAGES} link={(id) => <Link href={href(id)}>{t('purchases.approvals.open')}</Link>} focus mayApprove={() => shown}>
      {(a) => <><Figures id={a.recordId} /><PurchaseOrderLines id={a.recordId} /></>}
    </ApprovalReview>
  );
}
