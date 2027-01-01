'use client';
// A stock approval under review (RAD-272): its own page and Approvals both open it from here.
import {
  getStockAdjustment, getStockCount, listStockAdjustments, listStockCounts, stockAdjustmentApproval,
  stockCountApproval,
} from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ApprovalReview, onScreen } from '../../approval-review.tsx';
import { STOCK_MESSAGES } from '../shared.tsx';
import { AdjustmentLines, CountLines } from '../../approvals/lines.tsx';

export const KINDS = [
  { key: 'count', approval: stockCountApproval, href: (id: string) => `/stock/counts/${id}`, refresh: [getStockCount, listStockCounts] },
  { key: 'adjustment', approval: stockAdjustmentApproval, href: (id: string) => `/stock/adjustments/${id}`, refresh: [getStockAdjustment, listStockAdjustments] },
] as const;
export type Kind = (typeof KINDS)[number];
type Pending = { id: string; recordId: string; requestedAt: string; requestedBy: { displayName: string | null } };
export const who = (p: Pending['requestedBy']) => p.displayName ?? t('stock.approvals.someone');

const LINES = { count: CountLines, adjustment: AdjustmentLines };

export function Review({ kind, request }: { kind: Kind; request: Pending }) {
  const Lines = LINES[kind.key];
  // Approve only with the lines on screen (the same read they show); each kind's first refresh is that read.
  const shown = onScreen(useApiQuery(kind.refresh[0], { id: request.recordId }));
  return (
    <ApprovalReview approval={kind.approval} id={request.id} refresh={kind.refresh} p="stock.approvals" who={who} messages={STOCK_MESSAGES} focus mayApprove={() => shown}
      link={(id) => <Link href={kind.href(id)}>{t('stock.approvals.open')}</Link>} h3>
      {(a) => <Lines id={a.recordId} />}
    </ApprovalReview>
  );
}
