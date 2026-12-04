// Documents' status moves by table (ADR-005 §7b, RAD-86): `state_transitions` holds the same for a SQL trigger, and a
// test checks they're equal. Cancelled is final.
export const STATE_TRANSITIONS: Readonly<Record<string, readonly (readonly [from: string, to: string])[]>> = {
  payments: [['draft', 'posted'], ['posted', 'cancelled']],
  transfers: [['draft', 'posted'], ['posted', 'cancelled']],
  price_list_versions: [['draft', 'approved'], ['approved', 'superseded']],
  deliveries: [['draft', 'posted'], ['posted', 'cancelled']],
  delivery_returns: [['draft', 'posted'], ['posted', 'cancelled']],
  invoices: [['draft', 'posted'], ['posted', 'cancelled']],
  credit_notes: [['draft', 'posted'], ['posted', 'cancelled']],
  stock_transfers: [['draft', 'posted'], ['posted', 'cancelled']],
  stock_counts: [['draft', 'posted'], ['posted', 'cancelled']],
  stock_adjustments: [['draft', 'posted'], ['posted', 'cancelled']],
  // Opening balances (RAD-162, ADR-009 §14): a second person approves (posted) or turns them down (rejected), both final.
  opening_balances: [['draft', 'posted'], ['draft', 'rejected']],
  // Moved by its service (ADR-008 §2); closed → placed when a cancelled receipt reopens a line (RAD-137).
  purchase_orders: [['draft', 'placed'], ['placed', 'closed'], ['closed', 'placed'], ['draft', 'cancelled'], ['placed', 'cancelled']],
  goods_receipts: [['draft', 'posted'], ['posted', 'cancelled']],
  purchase_bills: [['draft', 'posted'], ['posted', 'cancelled']],
  expenses: [['draft', 'posted'], ['posted', 'cancelled']],
  supplier_returns: [['draft', 'posted'], ['posted', 'cancelled']],
  job_work_challans: [['draft', 'posted'], ['posted', 'cancelled']],
  job_work_receipts: [['draft', 'posted'], ['posted', 'cancelled']],
};

/** A quote's statuses (ADR-007 §1): it posts nothing, so its service moves it and a CHECK holds the values. */
export const SALES_QUOTE_STATUSES = ['draft', 'sent', 'accepted', 'declined', 'expired'] as const;
export type SalesQuoteStatus = (typeof SALES_QUOTE_STATUSES)[number];
/** An order's statuses (ADR-007 §1): closed when every line is delivered, or closed short with a reason (RC-125). */
export const SALES_ORDER_STATUSES = ['draft', 'confirmed', 'closed', 'cancelled'] as const;
export type SalesOrderStatus = (typeof SALES_ORDER_STATUSES)[number];
/** A purchase order's statuses (ADR-008 §1): cancelled only while nothing has been received against it. */
export const PURCHASE_ORDER_STATUSES = ['draft', 'placed', 'closed', 'cancelled'] as const;
export const PURCHASE_BILL_STATUSES = ['draft', 'posted', 'cancelled'] as const; // ADR-008 §1
