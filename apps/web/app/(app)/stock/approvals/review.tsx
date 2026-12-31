'use client';
// A stock approval under review (RAD-272): its own page and Approvals both open it from here.
import {
  getStockAdjustment, getStockCount, getStockTransfer, listStockAdjustments, listStockCounts, listStockTransfers, stockAdjustmentApproval,
  stockCountApproval, stockTransferApproval,
} from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { t } from '../../../../lib/i18n/index.ts';
import { ApprovalReview } from '../../approval-review.tsx';
import { STOCK_MESSAGES } from '../shared.tsx';
import { AdjustmentLines, CountLines, TransferLines } from '../../approvals/lines.tsx';

export const KINDS = [
  { key: 'count', approval: stockCountApproval, href: (id: string) => `/stock/counts/${id}`, refresh: [getStockCount, listStockCounts] },
  { key: 'adjustment', approval: stockAdjustmentApproval, href: (id: string) => `/stock/adjustments/${id}`, refresh: [getStockAdjustment, listStockAdjustments] },
  { key: 'transfer', approval: stockTransferApproval, href: (id: string) => `/stock/transfers/${id}`, refresh: [getStockTransfer, listStockTransfers] },
] as const;
export type Kind = (typeof KINDS)[number];
type Pending = { id: string; recordId: string; requestedAt: string; requestedBy: { displayName: string | null } };
export const who = (p: Pending['requestedBy']) => p.displayName ?? t('stock.approvals.someone');

const LINES = { count: CountLines, adjustment: AdjustmentLines, transfer: TransferLines };

export function Review({ kind, request }: { kind: Kind; request: Pending }) {
  const Lines = LINES[kind.key];
  return (
    <ApprovalReview approval={kind.approval} id={request.id} refresh={kind.refresh} p="stock.approvals" who={who} messages={STOCK_MESSAGES}
      link={(id) => <Link href={kind.href(id)}>{t('stock.approvals.open')}</Link>} h3>
      {(a) => <Lines id={a.recordId} />}
    </ApprovalReview>
  );
}
