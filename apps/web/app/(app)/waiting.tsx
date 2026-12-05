'use client';
// Home's "Waiting for you" (RAD-194): one row per step this person can act on, with how many are waiting, each a link to the
// list behind it. A row is shown only to a holder of the key its count route needs, and the server counts in the reader's record
// scope as the list does, so the number is the list's. A status step opens its list on that status (?status=); an approval
// queue opens its approvals screen. A module's slice adds its rows here.
import { getJobQueue, listCounterForms } from '@radcore/lib-service/contract';
import { expenseCashApproval, filingUndoApproval, periodUnlockApproval } from '@radcore/lib-accounts/contract';
import { countPurchasing, purchaseBillApproval, purchaseOrderApproval } from '@radcore/lib-purchasing/contract';
import {
  countOrders, countQuotes, countSalesDrafts, creditNoteApproval, deliveryOverrideApproval, invoiceOverrideApproval, orderOverrideApproval, priceListApproval,
} from '@radcore/lib-sales/contract';
import { stockAdjustmentApproval, stockCountApproval, stockTransferApproval } from '@radcore/lib-stock/contract';
import type { Contract } from '@radcore/lib-common';
import Link from 'next/link';
import { useMe } from '../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../lib/api/query.ts';
import { t } from '../../lib/i18n/index.ts';

type Step = { key: string; perm: string; also?: string; contract: Contract; href: string; n: (answer: never) => number | undefined };

// `also`: a second key the list behind the row needs (the cash-expense queue opens expense records, which expenses:read opens).
const approval = (key: string, a: { countPending: Contract }, perm: string, href: string, also?: string): Step =>
  ({ key, perm, ...(also === undefined ? {} : { also }), contract: a.countPending, href, n: (r: { pending: number }) => r.pending });
const status = (key: string, perm: string, contract: Contract, href: string, n: Step['n']): Step => ({ key, perm, contract, href, n });

const STEPS: readonly Step[] = [
  status('quotesDraft', 'sales:read', countQuotes, '/sales/quotes?status=draft', (r: { byStatus: Record<string, number> }) => r.byStatus['draft']),
  status('ordersToDeliver', 'sales:read', countOrders, '/sales/orders?status=confirmed', (r: { byStatus: Record<string, number> }) => r.byStatus['confirmed']),
  status('invoicesDraft', 'sales:read', countSalesDrafts, '/sales/invoices?status=draft', (r: { invoices: number }) => r.invoices),
  status('deliveriesDraft', 'sales:read', countSalesDrafts, '/sales/deliveries?status=draft', (r: { deliveries: number }) => r.deliveries),
  status('purchaseOrdersToReceive', 'purchasing:read', countPurchasing, '/purchases/orders?status=placed', (r: { ordersPlaced: number }) => r.ordersPlaced),
  status('billsToMatch', 'purchasing:read', countPurchasing, '/purchases/bills?status=draft', (r: { billsDraft: number }) => r.billsDraft),
  status('overdue', 'jobs:read', getJobQueue, '/workshop/jobs', (r: { jobs: { clock: { state: string } | null }[] }) => r.jobs.filter((j) => j.clock?.state === 'overdue').length),
  status('atCounter', 'jobs:intake', listCounterForms, '/workshop/counter', (r: { forms: unknown[] }) => r.forms.length),
  approval('overrideOrder', orderOverrideApproval, 'sales:override', '/sales/approvals'),
  approval('overrideDelivery', deliveryOverrideApproval, 'sales:override', '/sales/approvals'),
  approval('overrideInvoice', invoiceOverrideApproval, 'sales:override', '/sales/approvals'),
  approval('creditNote', creditNoteApproval, 'credit_notes:approve', '/sales/approvals'),
  approval('purchaseOrder', purchaseOrderApproval, 'purchasing:approve', '/purchases/approvals'),
  approval('purchaseBill', purchaseBillApproval, 'bills:approve', '/purchases/bills/approvals'),
  approval('stockTransfer', stockTransferApproval, 'stock:approve', '/stock/approvals'),
  approval('stockCount', stockCountApproval, 'stock:approve', '/stock/approvals'),
  approval('stockAdjustment', stockAdjustmentApproval, 'stock:approve', '/stock/approvals'),
  approval('expenseCash', expenseCashApproval, 'payments:approve', '/accounts/expenses/approvals', 'expenses:read'),
  approval('periodUnlock', periodUnlockApproval, 'books:unlock', '/accounts/period/approvals'),
  approval('filingUndo', filingUndoApproval, 'books:unlock', '/accounts/gst/filings/approvals'),
  approval('priceList', priceListApproval, 'prices:approve', '/admin/price-approvals'),
];

function Row({ step }: { step: Step }) {
  const q = useApiQuery(step.contract, {} as never);
  const n = q.data === undefined ? undefined : step.n(q.data as never);
  // A count that fails or hasn't come is simply not shown, as the count cards above a list are.
  if (n === undefined) return null;
  return (
    <li>
      <Link className="waiting-row" href={step.href}>
        <span className="waiting-n">{n}</span>
        <span>{t(`home.waiting.${step.key}` as 'home.waiting.quotesDraft')}</span>
      </Link>
    </li>
  );
}

export function Waiting() {
  const { permissions } = useMe();
  const mine = STEPS.filter((s) => permissions.includes(s.perm) && (s.also === undefined || permissions.includes(s.also)));
  if (mine.length === 0) return null;
  return (
    <section aria-labelledby="waiting-h">
      <h2 id="waiting-h">{t('home.waiting')}</h2>
      <ul className="waiting-list">{mine.map((s) => <Row key={s.key} step={s} />)}</ul>
    </section>
  );
}
