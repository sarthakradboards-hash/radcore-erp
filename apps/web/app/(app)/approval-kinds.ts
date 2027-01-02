// Every kind of approval (RAD-253): Home's counts and the Approvals page read this one list, so a new kind is added here once.
// `perm` decides it; `also` is a second key its own page needs to show what is being decided. Its name is `home.waiting.<key>`.
import { cashLimitApproval, expenseCashApproval, filingUndoApproval, manualJournalApproval, periodUnlockApproval, supplierPaymentApproval } from '@radcore/lib-accounts/contract';
import { bankApproval, monthApproval, salaryApproval } from '@radcore/lib-payroll/contract';
import type { approvalContracts } from '@radcore/lib-platform/contract';
import { purchaseBillApproval, purchaseOrderApproval } from '@radcore/lib-purchasing/contract';
import { creditNoteApproval, deliveryOverrideApproval, invoiceOverrideApproval, orderOverrideApproval, priceListApproval, unitSwapApproval } from '@radcore/lib-sales/contract';
import { openingBalancesApproval, stockAdjustmentApproval, stockCountApproval } from '@radcore/lib-stock/contract';

export type ApprovalKind = {
  key: string; perm: string; also?: string;
  approval: Pick<ReturnType<typeof approvalContracts<string>>, 'listPending' | 'countPending' | 'getApproval'>;
  /** The page it is decided on; `record` when that is the record's own page. */
  href: string; record?: (recordId: string) => string;
};

export const APPROVAL_KINDS: readonly ApprovalKind[] = [
  { key: 'overrideOrder', perm: 'sales:override', approval: orderOverrideApproval, href: '/sales/approvals' },
  { key: 'overrideDelivery', perm: 'sales:override', approval: deliveryOverrideApproval, href: '/sales/approvals' },
  { key: 'overrideInvoice', perm: 'sales:override', approval: invoiceOverrideApproval, href: '/sales/approvals' },
  { key: 'creditNote', perm: 'credit_notes:approve', approval: creditNoteApproval, href: '/sales/approvals' },
  { key: 'unitSwap', perm: 'stock:approve', approval: unitSwapApproval, href: '/sales/approvals' },
  { key: 'purchaseOrder', perm: 'purchasing:approve', approval: purchaseOrderApproval, href: '/purchases/approvals' },
  { key: 'purchaseBill', perm: 'bills:approve', approval: purchaseBillApproval, href: '/purchases/bills/approvals' },
  { key: 'stockCount', perm: 'stock:approve', approval: stockCountApproval, href: '/stock/approvals' },
  { key: 'stockAdjustment', perm: 'stock:approve', approval: stockAdjustmentApproval, href: '/stock/approvals' },
  { key: 'expenseCash', perm: 'payments:approve', also: 'expenses:read', approval: expenseCashApproval, href: '/accounts/expenses/approvals' },
  { key: 'cashLimit', perm: 'payments:approve', also: 'payments:read', approval: cashLimitApproval, href: '/accounts/payments/approvals' },
  { key: 'manualJournal', perm: 'journal:approve', also: 'journal:read', approval: manualJournalApproval, href: '/accounts/journal/approvals' },
  { key: 'supplierPayment', perm: 'payments:approve', also: 'payments:read', approval: supplierPaymentApproval, href: '/approvals' },
  { key: 'periodUnlock', perm: 'books:unlock', approval: periodUnlockApproval, href: '/accounts/period/approvals' },
  { key: 'filingUndo', perm: 'books:unlock', approval: filingUndoApproval, href: '/accounts/gst/filings/approvals' },
  { key: 'priceList', perm: 'prices:approve', approval: priceListApproval, href: '/admin/price-approvals' },
  { key: 'salaryChange', perm: 'payroll:approve', also: 'pay:read', approval: salaryApproval, href: '/hr/pay-approvals' },
  { key: 'bankChange', perm: 'payroll:approve', also: 'pay:read', approval: bankApproval, href: '/hr/pay-approvals' },
  { key: 'payrollMonth', perm: 'payroll:approve', also: 'pay:read', approval: monthApproval, href: '/hr/pay-approvals' },
  { key: 'openingBalances', perm: 'migration:approve', also: 'reports:read', approval: openingBalancesApproval,
    href: '/accounts/vyapar/opening', record: (id) => `/accounts/vyapar/opening/${id}` },
];

export const kindsFor = (permissions: readonly string[]) =>
  APPROVAL_KINDS.filter((k) => permissions.includes(k.perm) && (k.also === undefined || permissions.includes(k.also)));
