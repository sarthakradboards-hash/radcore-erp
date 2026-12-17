// The printouts' routes (RAD-120): each renders in its `before` step, so it needs the secrets library to mount.
import { definePrintRoute } from '@radcore/lib-platform';
import { purchaseOrderPrint, supplierReturnPrint } from '@radcore/lib-purchasing';
import { printPurchaseOrder, printSupplierReturn } from '@radcore/lib-purchasing/contract';
import { challanPrint, invoicePrint, quotePrint, receiptPrint } from '@radcore/lib-sales';
import { printChallan, printInvoice, printQuote, printReceipt } from '@radcore/lib-sales/contract';
import { jobReceiptPrint } from '@radcore/lib-service';
import { printJobReceipt } from '@radcore/lib-service/contract';
import { payslipPrint } from '@radcore/lib-payroll';
import { printPayslip } from '@radcore/lib-payroll/contract';
import { jobWorkChallanPrint } from '@radcore/lib-stock';
import { printJobWorkChallan } from '@radcore/lib-stock/contract';

export default [
  definePrintRoute(printInvoice, invoicePrint),
  definePrintRoute(printChallan, challanPrint),
  definePrintRoute(printQuote, quotePrint),
  definePrintRoute(printReceipt, receiptPrint),
  definePrintRoute(printPurchaseOrder, purchaseOrderPrint),
  definePrintRoute(printSupplierReturn, supplierReturnPrint),
  definePrintRoute(printJobWorkChallan, jobWorkChallanPrint),
  definePrintRoute(printJobReceipt, jobReceiptPrint),
  definePrintRoute(printPayslip, payslipPrint),
];
