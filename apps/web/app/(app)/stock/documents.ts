/** A stock document's page, by the table a movement or a unit's event names; one without a page shows as text. */
export const PAGES: Partial<Record<string, string>> = {
  goods_receipts: '/purchases/receipts', deliveries: '/sales/deliveries', delivery_returns: '/sales/delivery-returns',
  invoices: '/sales/invoices', stock_transfers: '/stock/transfers', stock_adjustments: '/stock/adjustments', stock_counts: '/stock/counts',
  job_work_challans: '/stock/job-work', job_work_receipts: '/stock/job-work/receipts', sales_orders: '/sales/orders',
  credit_notes: '/sales/credit-notes', purchase_bills: '/purchases/bills', supplier_returns: '/purchases/returns',
  opening_balances: '/accounts/vyapar/opening',
};
/** Opening documents: read with reports:read. */
export const REPORTS = new Set(['opening_balances']);
/** Sales documents: linked only for a reader who may open them, so never a dead end. */
export const SALES = new Set(['deliveries', 'delivery_returns', 'invoices', 'sales_orders', 'credit_notes']);
/** Purchasing documents: the same. */
export const PURCHASES = new Set(['goods_receipts', 'supplier_returns', 'purchase_bills']);
