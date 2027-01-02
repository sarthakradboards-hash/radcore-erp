// lib-accounts' entry (ADR-001 §2): its services, for the api's route file and for other libraries.
export {
  addAccount, changeAccount, chartOfAccounts, entryDates, journalEntryById, journalPage, manualJournalSpec, ownJournalRequests, postManual, reverseJournalEntry, stockInHand, systemBalance, trialBalance,
} from './services/books.ts';
export {
  addExpenseCategory, categoryPairs, changeExpenseCategory, expenseCategoriesList,
} from './services/expense-categories.ts';
export {
  addExpense, cancelExpenseNow, changeExpense, dropExpenseDraft, expenseCashSpec, getExpenseById, listExpensesPage, postExpenseNow,
} from './services/expenses.ts';
export { putTdsRate, tdsRatesPage, tdsSectionsList } from './services/tds-rates.ts';
export { bookTds, defaultTdsSection, reverseTds, setTdsTerms, tdsTermsOf } from './services/tds-booking.ts';
export { askToUndoFiling, filingsPage, filingUndoSpec, markFiling, returnFiled } from './services/filings.ts';
export { addAdjustment, gstAdjustmentsOf, removeAdjustment } from './services/gst-adjustments.ts';
export { gstBooksProblems } from './services/gst-books.ts';
export { cancelGstPaymentNow, gstPaymentsPage, payGst } from './services/gst-payments.ts';
export { depositTds, tdsDeductionsPage, tdsPayableFigures } from './services/tds-deposits.ts';
export { companyForInvoice, getCompanyProfile, setCompanyProfile } from './services/company.ts';
export {
  claimedInputGst, holdPeriod, JOURNAL_SERIES, lockPeriod, openFinancialYear, postEntry, postManualJournal, reverseEntriesOf, reverseEntry,
  type JournalLine, type Posted,
} from './services/journal.ts';
export {
  cancelPayment, cashLimitSpec, supplierPaymentSpec, DEFAULT_CREDIT_DAYS, heldLeft, holdHeld, moneyAccount, moneyAccountRefusal, PAYMENT_SERIES, RECEIPT_SERIES,
  recordCounterReceipt, recordHeldReceipt, recordPayment, refundCredit, refundHeld, systemAccountId,
} from './services/payments.ts';
export { getPaymentById, listPaymentsPage, moneyReceivedByAccount, receiptTotals } from './services/payment-reads.ts';
export { cancelTransfer, recordTransfer, TRANSFER_SERIES, transferById, transfersPage } from './services/transfers.ts';
export {
  importStatement, markStatementUnreadable, readStatementFile, statementFileReader, statementFormatOf, statementImportById, statementImportJob, statementImportsPage, statementLinesPage, storeStatement, undoStatementImport,
} from './services/bank-statements.ts';
export type { StatementLayout } from './services/statement-layouts.ts';
export { AUTO_MATCH_BATCH, autoMatch, autoMatchBatch, bankAutoMatchJob, bookCharge, bookLinesPage, matchCandidates, matchLines, refuseIfAnyMatched, refuseIfMatched, unmatch } from './services/bank-matching.ts';
export { reconciliation } from './services/bank-reconciliation.ts';
export {
  askToUnlock, closeYear, moveLockForward, periodState, periodUnlockSpec, type BooksCheck,
} from './services/period-lock.ts';
export { balanceSheet, profitAndLoss, trialBalanceReport } from './services/reports.ts';
export { accountLedger, cashBook, dayBook, partyLedger } from './services/ledgers.ts';
export { reportExports } from './services/report-exports.ts';
export { ageing } from './services/ageing.ts';
export { profitByBill, profitByCustomer, swapCosts } from './services/profit.ts';
export { partyReceivable } from './services/receivables.ts';
export { accountNamesOf, listMoneyAccountsNow } from './services/money-accounts.ts';
// A receipt for its printout (RAD-120): lib-sales' template prints it.
export { receiptForPrint } from './services/receipts.ts';
export { partyStatement, toCollectPage } from './services/collect.ts';
export { supplierNumbers, toPayPage, toPayParty } from './services/to-pay.ts';
export { remind, remindersPage, type ReminderLinkFor } from './services/reminders.ts';
export {
  allocatePayment, applyCredit, creditApplicationsOf, creditsOn, paidOf, receiptsApplied, refundsOf, reverseAllocation, reverseCreditApplication,
} from './services/allocations.ts';
export type { Receivable } from './rules/receivable.ts';
export {
  addDeskCustomer, addParty, changeParty, getPartyById, holdParty, isDeskCustomer, samePerson, listPartiesPage, partiesWithPhone, partyIdsNamed, partyNames, partyWithGstin, partyWithPhone, setCreditTerms,
  systemPartyId,
} from './services/parties.ts';
export { mergeParty, partyMerges } from './services/party-merge.ts';
export { listFilterOf } from './services/list-filter.ts';
// Moving from Vyapar (RAD-162): the import steps, for the API's routes and the worker's import job.
export { findParties } from './services/find.ts';
export { vyaparParties } from './services/vyapar-parties.ts';
export { vyaparTds } from './services/vyapar-tds.ts';
export { onOpeningBill, vyaparOpenDocuments } from './services/vyapar-open-documents.ts';
export { openingDocumentById, openingDocumentsPage, openingInvoiceNumbers, openingInvoiceToCredit } from './services/opening-documents.ts';
// The parallel month (RAD-167): the daily compare's job for the worker, and its reads.
export { compareDayNow, dayByDate, daysPage, figuresPage, markDayRefused, readDayFiles, reconcileDay, reconcileDayContract } from './services/reconcile.ts';
export { giveReasons, markReconciled, signWeek } from './services/reconcile-signoff.ts';

// The kinds a sale may name, for lib-sales' sellingTo and the parties list's sellsTo filter (RAD-131).
export { BUYS_FROM_KINDS, SELLS_TO_KINDS, shipAddressText } from './contract.ts';

// This library's settings and number series, for apps/api's catalogue (RAD-132, ADR-001 §8c).
import type { Series, SettingDef } from '@radcore/lib-platform';
import { EXPENSE_SERIES as spent } from './services/expenses.ts';
import { TDS_DEPOSIT_SERIES as tdsDeposited } from './services/tds-deposits.ts';
import { GST_PAYMENT_SERIES as gstPaid } from './services/gst-payments.ts';
import { JOURNAL_SERIES as journal } from './services/journal.ts';
import { CUT_OVER_DATE as cutOver, OPENING_SERIES as opening } from './services/cut-over.ts';
import { TRANSFER_SERIES as transferred } from './services/transfers.ts';
import { YEAR_END_CHECKLIST as yearEnd } from './services/period-lock.ts';
import { MATCH_DAYS as matchDays } from './services/bank-matching.ts';
import { FILING_FREQUENCY as filingFrequency, FILING_START as filingStart } from './services/filings.ts';
import { CASH_PAYMENT_LIMIT as cashOut, CASH_RECEIPT_LIMIT as cashIn, DEFAULT_CREDIT_DAYS as creditDays, PAYMENT_SERIES as paid,
  RECEIPT_SERIES as received, SUPPLIER_PAYMENT_LIMIT as supplierOut } from './services/payments.ts';
export const settings: readonly SettingDef<unknown>[] = [cashIn, cashOut, supplierOut, creditDays, yearEnd, matchDays, filingFrequency, filingStart, cutOver];
export const series: readonly Series[] = [journal, received, paid, transferred, spent, tdsDeposited, gstPaid, opening];
export { CUT_OVER_DATE, OPENING_SERIES } from './services/cut-over.ts';
export { closeOpening, OPENING_CLOSED_ON, refuseIfOpeningClosed } from './services/opening-close.ts';
export { paymentStatusOf, paymentStatusWhere } from './services/payment-status.ts';
