'use client';
// Purchase bill approvals (RAD-143 on RAD-138's approval routes, RAD-38): bills with a line or charges past the tolerance, oldest
// first, for someone else holding bills:approve. A request shows what approving posts (the supplier's invoice, the totals, and the
// lines past the tolerance, read from the bill itself) and approves exactly the version shown, which posts it, or rejects it with
// a reason. Approve shows only once those figures are on screen (auditor-3 on #337). The server re-checks everything approving
// depends on; the screen only words its refusals.
import { formatMoney } from '@radcore/lib-common';
import { getPurchaseBill, listPurchaseBills, purchaseBillApproval } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { asWritten } from '../../../admin/decimal.ts';
import { ApprovalQueue, ApprovalReview } from '../../../approval-review.tsx';
import { PURCHASE_MESSAGES } from '../../shared.tsx';

type Pending = { id: string; recordId: string; requestedAt: string; requestedBy: { displayName: string | null } };
const who = (p: Pending['requestedBy']) => p.displayName ?? t('purchases.approvals.someone');
const href = (id: string) => `/purchases/bills/${id}`;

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
        <dt>{t('purchases.bill.statedTotal')}</dt><dd>{formatMoney(b.statedTotal)}</dd>
        <dt>{t('purchases.bill.workedTotal')}</dt><dd>{b.amounts.total === null ? t('purchases.none') : formatMoney(b.amounts.total)}</dd>
      </dl>
      {past.length === 0 && pastJobWork.length === 0 ? null : (
        <ul aria-label={t('purchases.bill.approvals.why')}>
          {past.map((l) => (
            <li key={l.id}>{t(l.overPoRate === null ? 'purchases.bill.approvals.freeLine' : 'purchases.bill.approvals.line',
              { name: l.name, over: l.overPoRate === null ? '' : asWritten(l.overPoRate), po: l.poNumber })}</li>
          ))}
          {pastJobWork.map((l) => (
            <li key={l.id}>{t('purchases.bill.approvals.jobWorkLine', { name: l.name, over: l.overChargeRate === null ? '' : asWritten(l.overChargeRate),
              receipt: l.receiptNumber ?? '' })}</li>
          ))}
        </ul>
      )}
      {b.chargesOverTolerance ? <p>{t('purchases.bill.chargesPast')}</p> : null}
    </>
  );
}

function Review({ request }: { request: Pending }) {
  // Neither decision is offered until the bill's figures are on screen: deciding needs the bill read (purchasing:read),
  // so a role that only approves would be refused either way (e2e-playwright on #397).
  const shown = useApiQuery(getPurchaseBill, { id: request.recordId }).data !== undefined;
  return (
    <ApprovalReview approval={purchaseBillApproval} id={request.id} refresh={[getPurchaseBill, listPurchaseBills]} p="purchases.approvals"
      ap="purchases.bill.approvals" who={who} messages={PURCHASE_MESSAGES} hideActions={!shown}
      link={(id) => <Link href={href(id)}>{t('purchases.bill.approvals.open')}</Link>}>
      {(a) => <Figures id={a.recordId} />}
    </ApprovalReview>
  );
}

export default function PurchaseBillApprovalsPage() {
  const mayDecide = useMe().permissions.includes('bills:approve');
  return (
    <>
      <h1>{t('purchases.bill.approvals.title')}</h1>
      <p>{t('purchases.bill.approvals.intro')}</p>
      {!mayDecide ? <p>{t('purchases.bill.approvals.none')}</p> : (
        <ApprovalQueue approval={purchaseBillApproval} p="purchases.approvals" caption={t('purchases.bill.approvals.title')}
          empty={t('purchases.bill.approvals.empty')} who={who} label={(r) => t('purchases.bill.approvals.review.for', { who: who(r.requestedBy) })}
          doc={{ id: 'bill', header: t('purchases.bill.approvals.col.bill'), cell: (r) => <Link href={href(r.recordId)}>{t('purchases.bill.approvals.open')}</Link> }}>
          {(r) => <Review request={r} />}
        </ApprovalQueue>
      )}
    </>
  );
}
