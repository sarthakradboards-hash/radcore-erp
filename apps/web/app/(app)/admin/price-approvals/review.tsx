'use client';
// A price list under review (RAD-272): its own page and Approvals both open it from here.
import { getPriceList, getPriceListChanges, listPriceLists, priceListApproval } from '@radcore/lib-sales/contract';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { PriceChanges } from '../price-lists/changes.tsx';
import { ApprovalReview, onScreen } from '../../approval-review.tsx';
import { MESSAGES } from '../shared.tsx';
import type { PendingApproval as Pending } from '../types.ts';

export const { listPending } = priceListApproval;
/** Who sent it, by name; never the raw id. */
export const who = (p: Pending['requestedBy']) => p.displayName ?? t('admin.audit.unknown');
const CODES = ['own_request', 'approver_too_new', 'version_changed', 'not_pending'] as const;
const APPROVAL_MESSAGES = { ...MESSAGES, ...Object.fromEntries(CODES.map((c) => [c, t(`admin.approvals.err.${c}`)])) };

export function Review({ request }: { request: Pending }) {
  // Approve only with the changes on screen (the same read PriceChanges shows).
  const shown = onScreen(useApiQuery(getPriceListChanges, { id: request.recordId }));
  return (
    <ApprovalReview approval={priceListApproval} id={request.id} refresh={[listPriceLists, getPriceList]} p="admin.approvals" who={who}
      messages={APPROVAL_MESSAGES} focus mayApprove={() => shown}>
      {(a) => <PriceChanges versionId={a.recordId} failed={t('admin.approvals.unreadable')} />}
    </ApprovalReview>
  );
}
