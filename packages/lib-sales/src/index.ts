// lib-sales's entry (ADR-001 §2): its services, for the api's route file and for the libraries that sell.
export { checkSale, overrideApproval, type SaleLine } from './services/checks.ts';
export { discountAllowed, discountLimitFor, listLimits, setLimit } from './services/discounts.ts';
export { getPartyList, salePrice, setPartyList } from './services/party-price-lists.ts';
export { vyaparItems } from './services/vyapar-items.ts';
export { getChanges, listRatesPage } from './services/price-list-views.ts';
export {
  addList, askApproval, changeList, getList, getVersion, listListsPage, priceFor, priceListApproval, priceOf, putRates, setTax,
  startDraft,
} from './services/price-lists.ts';
export {
  addOrder, askOrderOverride, cancelOrderNow, changeOrder, closeOrderNow, confirmOrderNow, dropJobBill, dropOrder, getOrderById, listOrdersPage,
  ORDER_SERIES,
} from './services/orders.ts';
export { orderOverride } from './services/order-checks.ts';
export {
  closeOnlineOrderRefundNow, listOnlineOrdersNow, rejectOnlineOrderNow, releaseOnlineOrderNow, SHOPIFY_SHOP_DOMAIN, shopifyCancelJob, shopifyOrderJob, shopifyPaymentJob,
  shopifyUpdateJob, takeShopifyCancel, takeShopifyOrder, takeShopifyTransaction,
} from './services/shopify-orders.ts';
export { takeShopifyUpdate } from './services/shopify-edits.ts';
export { shopifyPayoutJob, takeShopifyPayout } from './services/shopify-payouts.ts';
export { closeHeldPayoutNow, importSettlementsNow, listHeldPayoutsNow, markSettlementUnreadable, readSettlementFile, settlementImportById, settlementImportJob, settlementImportsPage, undoSettlementImportNow, storeSettlements } from './services/settlement-imports.ts';
export { shopifyRefundJob, takeShopifyRefund } from './services/shopify-refunds.ts';
export { findSalesDocuments } from './services/find.ts';
export { salesStockNumbers } from './services/document-numbers.ts';
export { unitBuyer } from './services/unit-buyer.ts';
export { deliveryReturnCounts, orderCounts, quoteCounts, salesDraftCounts } from './services/document-counts.ts';
export {
  addDelivery, askDeliveryOverride, changeDelivery, DELIVERY_SERIES, dropDelivery, getDeliveryById, listDeliveriesPage, listToInvoicePage,
  postDeliveryNow, saveDeliveryCourier,
} from './services/deliveries.ts';
export { commissionAgents, commissionDue, commissionsOfMonth, holdCommission } from './services/commission.ts';
export { agentNames, listAgentsByName, saveAgentRate } from './services/agents.ts';
export { deliveryOverride } from './services/delivery-checks.ts';
export { askUnitSwap, unitSwapSpec } from './services/unit-swaps.ts';
export { addInvoice, changeInvoice, getInvoiceById, listInvoicesPage } from './services/invoices.ts';
export { salesDashboard } from './services/sales-dashboard.ts';
export { salesBy, salesExports } from './services/sales-report.ts';
export { amendInvoiceNow } from './services/invoice-amendments.ts';
export { cancelInvoiceNow } from './services/invoice-cancel.ts';
export { cancelEInvoiceNow, recordEInvoiceNow } from './services/e-invoice.ts';
export { remindWithLink } from './services/reminder-links.ts';
// The printouts' templates (RAD-120), each mounted with lib-platform's definePrintRoute.
export { challanPrint } from './print/challan.ts';
export { invoicePrint } from './print/invoice.ts';
export { quotePrint } from './print/quote.ts';
export { receiptPrint } from './print/receipt.ts';
export { emailInvoiceNow, INVOICE_EMAIL, invoiceEmailJob } from './services/invoice-email.ts';
export { DOCUMENT_LINK_DAYS, invoiceByLink, invoiceLinks, revokeInvoiceLinkNow, shareInvoiceLink } from './services/invoice-links.ts';
export { addCreditNote, listCreditNotesPage } from './services/credit-notes.ts';
export {
  askCreditNoteApproval, cancelCreditNoteNow, CREDIT_NOTE_SERIES, creditNoteApprovalSpec, dropCreditNote, getCreditNoteById,
} from './services/credit-note-post.ts';
export { cancelDeliveryNow, cancelDeliveryReturnNow } from './services/delivery-cancel.ts';
export { askInvoiceOverride, dropInvoice, INVOICE_SERIES, invoiceOverride, postInvoiceNow } from './services/invoice-post.ts';
export {
  addDeliveryReturn, changeDeliveryReturn, dropDeliveryReturn, getDeliveryReturnById, listDeliveryReturnsPage, postDeliveryReturnNow,
} from './services/delivery-returns.ts';
export { b2cLimit, quoteFromLead } from './services/lead-quote.ts';
export { emailQuoteNow, QUOTE_EMAIL, quoteEmailJob } from './services/quote-email.ts';
export { acceptQuoteNow, addQuote, changeQuote, closeQuoteNow, dropQuote, getQuoteById, listQuotesPage, sendQuoteNow } from './services/quotes.ts';
export {
  addAdvance, addBooking, cancelBookingNow, chooseUnit, getBookingById, listBookable, listBookingsPage, refundBookingNow, saveChecklist,
} from './services/bookings.ts';
export { listTestRidesPage, recordRide, scheduleRide } from './services/test-rides.ts';
export { jobBillTotal } from './services/document-amounts.ts';
export { invoiceJobDelivery, jobInvoiced, jobReceipts } from './services/job-invoice.ts';
export { CARD_ACCOUNT } from './services/quick-bill-receipts.ts';
export { completeBillNow, completeJobBill, holdBillNow, holdJobBill, jobBill, previewBill, quickBill } from './services/quick-bills.ts';
export { heldBillsPage, jobBillHold, orderOfDelivery } from './services/held-bills.ts';

// This library's settings and number series, for apps/api's catalogue (RAD-132, ADR-001 §8c).
import type { Series, SettingDef } from '@radcore/lib-platform';
import { CREDIT_NOTE_SERIES, CREDIT_NOTE_TAX_DEADLINE } from './services/credit-note-post.ts';
import { DELIVERY_RETURN_SERIES as returned } from './services/delivery-returns.ts';
import { DELIVERY_SERIES as delivered } from './services/deliveries.ts';
import { defaultDiscountLimit } from './services/discounts.ts';
import { DOCUMENT_LINK_DAYS } from './services/invoice-links.ts';
import { B2C_DETAILS_BASIS, B2C_DETAILS_LIMIT, INVOICE_LAG_DAYS, INVOICE_SERIES } from './services/invoice-post.ts';
import { ORDER_SERIES as ordered } from './services/orders.ts';
import { DEFAULT_PRICE_LIST } from './services/party-price-lists.ts';
import { QUOTE_SERIES as quoted } from './services/quotes.ts';
import { BOOKING_SERIES as booked } from './services/bookings.ts';
import { CARD_ACCOUNT } from './services/quick-bill-receipts.ts';
import { SHOPIFY_SHOP_DOMAIN } from './services/shopify-orders.ts';
import { SHOPIFY_ACCOUNT } from './services/shopify-payments.ts';
import { SHOPIFY_BANK_ACCOUNT } from './services/shopify-payouts.ts';
export const settings: readonly SettingDef<unknown>[] = [defaultDiscountLimit, DEFAULT_PRICE_LIST, INVOICE_LAG_DAYS, B2C_DETAILS_LIMIT, B2C_DETAILS_BASIS,
  CREDIT_NOTE_TAX_DEADLINE, DOCUMENT_LINK_DAYS, CARD_ACCOUNT, SHOPIFY_SHOP_DOMAIN, SHOPIFY_ACCOUNT, SHOPIFY_BANK_ACCOUNT];
export const series: readonly Series[] = [quoted, ordered, delivered, returned, INVOICE_SERIES, CREDIT_NOTE_SERIES, booked];
export { gdniByDeliveryLine } from './services/gdni.ts';
