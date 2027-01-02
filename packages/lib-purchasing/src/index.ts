// lib-purchasing's entry (ADR-001 §2): its services, for the api's route file.
export {
  addOrder, cancelOrder, changeOrder, closeOrder, dropOrder, getOrderById, listOrdersPage, ORDER_SERIES, orderApproval, placeOrder,
} from './services/orders.ts';
export { listOrderLimits, setOrderLimit } from './services/order-limits.ts';
export {
  addReceipt, cancelReceiptNow, changeReceipt, dropReceipt, getReceiptById, listReceiptsPage, postReceipt, RECEIPT_SERIES,
} from './services/receipts.ts';
export { receiptLinesFor } from './services/receipt-lines.ts';
export { grniByReceiptLine, jwcbClearedByLine } from './services/grni.ts';
export { purchaseOrderPrint } from './print/order.ts';
export { addReturn, cancelReturnNow, changeReturn, dropReturn, getReturnById, listReturnsPage, postReturn } from './services/returns.ts';
export { supplierReturnPrint } from './print/return.ts';
export { addShipment, changeShipment, dropShipment, getShipmentById, listShipmentsPage, shareOut } from './services/imports.ts';
export { liveBills } from './services/live-bills.ts';
export { addBill, changeBill, dropBill, getBillById, listBillsPage, previewBill } from './services/bills.ts';
export { BILL_SERIES, overPoRate } from './services/bill-checks.ts';
export { billApproval, cancelBillNow, postBillNow } from './services/bill-post.ts';
export { postSupplierCredit, supplierCreditsOf, type CreditNote } from './services/supplier-credits.ts';
export { buyingFrom, supplierNames } from './services/suppliers.ts';
export { purchasingCounts } from './services/counts.ts';
export { findPurchaseDocuments } from './services/find.ts';
export { purchaseRegister } from './services/register.ts';
export { purchasingReportExports } from './services/report-exports.ts';
export { purchaseStockNumbers } from './services/document-numbers.ts';

// This library's settings and number series, for apps/api's catalogue (RAD-132, ADR-001 §8c).
import type { Series, SettingDef } from '@radcore/lib-platform';
import { BILL_SERIES, BILL_TOLERANCE } from './services/bill-checks.ts';
import { ORDER_LIMIT_DEFAULT } from './services/order-limits.ts';
import { ORDER_SERIES } from './services/orders.ts';
import { RECEIPT_SERIES as received } from './services/receipts.ts';
import { DEBIT_NOTE_SERIES as debited } from './services/debit-notes.ts';
import { RETURN_SERIES as returned } from './services/returns.ts';
export const settings: readonly SettingDef<unknown>[] = [ORDER_LIMIT_DEFAULT, BILL_TOLERANCE];
export const series: readonly Series[] = [ORDER_SERIES, received, BILL_SERIES, returned, debited];
