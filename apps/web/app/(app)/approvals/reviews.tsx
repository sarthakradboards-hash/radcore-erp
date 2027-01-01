'use client';
// Which screen's Review decides each kind (RAD-272): the same component its own approvals page opens. A kind with none
// here is decided on the record's own page.
import { supplierPaymentApproval } from '@radcore/lib-accounts/contract';
import { bankApproval, monthApproval, salaryApproval } from '@radcore/lib-payroll/contract';
import type { ReactNode } from 'react';
import { Review as ExpenseReview } from '../accounts/expenses/approvals/review.tsx';
import { Review as UndoReview } from '../accounts/gst/filings/approvals/review.tsx';
import { Review as JournalReview } from '../accounts/journal/approvals/review.tsx';
import { Review as CashReview } from '../accounts/payments/approvals/review.tsx';
import { Review as UnlockReview } from '../accounts/period/approvals/review.tsx';
import { Review as PriceReview } from '../admin/price-approvals/review.tsx';
import { Review as PayReview } from '../hr/pay-approvals/review.tsx';
import { Review as PurchaseReview } from '../purchases/approvals/review.tsx';
import { Review as BillReview } from '../purchases/bills/approvals/review.tsx';
import { KINDS as SALES, Review as SalesReview } from '../sales/approvals/review.tsx';
import { KINDS as STOCK, Review as StockReview } from '../stock/approvals/review.tsx';
import type { Row } from './about.tsx';

const [order, delivery, invoice, credit, swap] = SALES;
const [count, adjustment] = STOCK;

const REVIEWS: Partial<Record<string, (request: Row) => ReactNode>> = {
  overrideOrder: (r) => <SalesReview kind={order} request={r} />,
  overrideDelivery: (r) => <SalesReview kind={delivery} request={r} />,
  overrideInvoice: (r) => <SalesReview kind={invoice} request={r} />,
  creditNote: (r) => <SalesReview kind={credit} request={r} />,
  unitSwap: (r) => <SalesReview kind={swap} request={r} />,
  purchaseOrder: (r) => <PurchaseReview request={r} />,
  purchaseBill: (r) => <BillReview request={r} />,
  stockCount: (r) => <StockReview kind={count} request={r} />,
  stockAdjustment: (r) => <StockReview kind={adjustment} request={r} />,
  expenseCash: (r) => <ExpenseReview request={r} />,
  cashLimit: (r) => <CashReview request={r} />,
  manualJournal: (r) => <JournalReview request={r} />,
  supplierPayment: (r) => <CashReview request={r} approval={supplierPaymentApproval} />,
  periodUnlock: (r) => <UnlockReview request={r} />,
  filingUndo: (r) => <UndoReview request={r} />,
  priceList: (r) => <PriceReview request={r} />,
  salaryChange: (r) => <PayReview approval={salaryApproval} id={r.id} />,
  bankChange: (r) => <PayReview approval={bankApproval} id={r.id} />,
  payrollMonth: (r) => <PayReview approval={monthApproval} id={r.id} />,
};
/** Where the record itself is, for the kinds that have a page of their own. */
const RECORDS: Partial<Record<string, (id: string) => string>> = {
  overrideOrder: order.href, overrideDelivery: delivery.href, overrideInvoice: invoice.href, creditNote: credit.href,
  stockCount: count.href, stockAdjustment: adjustment.href,
  purchaseOrder: (id) => `/purchases/orders/${id}`, purchaseBill: (id) => `/purchases/bills/${id}`,
  expenseCash: (id) => `/accounts/expenses/${id}`, cashLimit: (id) => `/accounts/payments/${id}`,
  supplierPayment: (id) => `/accounts/payments/${id}`,
};
export const recordPath = (key: string, recordId: string) => RECORDS[key]?.(recordId);

// Their own pages offer no Review without cost:read, so this page doesn't either.
const NEEDS_COST = ['purchaseOrder', 'purchaseBill'];

/** This person's Review for a kind, or undefined: the row then links to the page where it is decided. */
export const reviewFor = (key: string, permissions: readonly string[]) =>
  NEEDS_COST.includes(key) && !permissions.includes('cost:read') ? undefined : REVIEWS[key];
