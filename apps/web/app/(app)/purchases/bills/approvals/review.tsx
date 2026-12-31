'use client';
// A purchase bill under review (RAD-272): its own page and Approvals both open it from here.
import { FREE_ITEM, getPurchaseBill, listPurchaseBills, purchaseBillApproval } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ApprovalReview, onScreen } from '../../../approval-review.tsx';
import { PURCHASE_MESSAGES, showCost, writtenCost } from '../../shared.tsx';
import { BillLines } from '../../../approvals/lines.tsx';

type Pending = { id: string; recordId: string; requestedAt: string; requestedBy: { displayName: string | null } };
export const who = (p: Pending['requestedBy']) => p.displayName ?? t('purchases.approvals.someone');
export const href = (id: string) => `/purchases/bills/${id}`;

/** What approving posts: the supplier's invoice, the totals, and why it waits. */
function Figures({ id }: { id: string }) {
  const q = useApiQuery(getPurchaseBill, { id });
  const b = q.data;
  if (q.error !== null) return <p role="alert" className="kit-form-alert">{t('purchases.bill.approvals.cannotRead')}</p>;
  if (b === undefined) return <p>{t('loading')}</p>;
  const past = b.lines.flatMap((l) => (l.kind === 'goods' && l.overTolerance ? [l] : []));
  const pastJobWork = b.lines.flatMap((l) => (l.kind === 'job_work' && l.overTolerance === true ? [l] : []));
  return (
    <>
      <dl className="admin-facts" aria-label={t('purchases.approvals.figures')}>
        <dt>{t('purchases.approvals.supplier')}</dt><dd>{b.supplierName}</dd>
        <dt>{t('purchases.bill.supplierInvoice')}</dt><dd>{b.supplierInvoiceNumber}</dd>
        <dt>{t('purchases.bill.statedTotal')}</dt><dd>{showCost(b.statedTotal)}</dd>
        <dt>{t('purchases.bill.workedTotal')}</dt><dd>{b.amounts.total === null ? t('purchases.none') : showCost(b.amounts.total)}</dd>
      </dl>
      {past.length === 0 && pastJobWork.length === 0 ? null : (
        <><h3>{t('purchases.bill.approvals.why')}</h3>
        <ul aria-label={t('purchases.bill.approvals.why')}>
          {past.map((l) => (
            <li key={l.id}>{t(l.overPoRate === FREE_ITEM ? 'purchases.bill.approvals.freeLine' : 'purchases.bill.approvals.line',
              { name: l.name, over: writtenCost(l.overPoRate), po: l.poNumber })}</li>
          ))}
          {pastJobWork.map((l) => (
            <li key={l.id}>{t('purchases.bill.approvals.jobWorkLine', { name: l.name, over: writtenCost(l.overChargeRate),
              receipt: l.receiptNumber ?? '' })}</li>
          ))}
        </ul></>
      )}
      {b.chargesOverTolerance ? <p>{t('purchases.bill.chargesPast')}</p> : null}
    </>
  );
}

export function Review({ request }: { request: Pending }) {
  // Neither decision is offered until the bill's figures are on screen: deciding needs the bill read (purchasing:read),
  // so a role that only approves would be refused either way (e2e-playwright on #397).
  const shown = onScreen(useApiQuery(getPurchaseBill, { id: request.recordId }));
  return (
    <ApprovalReview approval={purchaseBillApproval} id={request.id} refresh={[getPurchaseBill, listPurchaseBills]} p="purchases.approvals"
      ap="purchases.bill.approvals" who={who} messages={PURCHASE_MESSAGES} focus hideActions={!shown}
      link={(id) => <Link href={href(id)}>{t('purchases.bill.approvals.open')}</Link>}>
      {(a) => <><Figures id={a.recordId} /><BillLines id={a.recordId} /></>}
    </ApprovalReview>
  );
}
