// Every piece of screen text goes through t() (RC-217). English only for now; Hindi (A-11) adds a second catalogue
// with the same keys, and the type below makes a missing key a compile error.
import { admin } from './admin.ts';
import { agents } from './agents.ts';
import { integrations } from './integrations.ts';
import { bank } from './bank.ts';
import { bookings } from './bookings.ts';
import { books } from './books.ts';
import { approvals } from './approvals.ts';
import { collect } from './collect.ts';
import { creditNotes } from './credit-notes.ts';
import { crm } from './crm.ts';
import { dashboard } from './dashboard.ts';
import { deliveries } from './deliveries.ts';
import { expenses } from './expenses.ts';
import { expenseEntries } from './expense-entries.ts';
import { expenseForm } from './expense-form.ts';
import { gst } from './gst.ts';
import { invoices } from './invoices.ts';
import { jobs } from './jobs.ts';
import { inward } from './inward.ts';
import { kit } from './kit.ts';
import { masters } from './masters.ts';
import { itemHistory } from './item-history.ts';
import { find } from './find.ts';
import { ops } from './ops.ts';
import { payments } from './payments.ts';
import { period } from './period.ts';
import { purchaseBills } from './purchase-bills.ts';
import { purchases } from './purchases.ts';
import { quickBill } from './quick-bill.ts';
import { reports } from './reports.ts';
import { sales } from './sales.ts';
import { stock } from './stock.ts';
import { testRides } from './test-rides.ts';
import { tdsDeposits } from './tds-deposits.ts';
import { tds } from './tds.ts';
import { transfers } from './transfers.ts';
import { tasks } from './tasks.ts';
import { vyapar } from './vyapar.ts';
import { compare } from './compare.ts';
import { counter } from './counter.ts';
import { technicians } from './technicians.ts';
import { hr } from './hr.ts';
import { hrTimeOff } from './hr-time-off.ts';
import { hrStatutory } from './hr-statutory.ts';
import { hrEmployees } from './hr-employees.ts';
import { whatsapp } from './whatsapp.ts';
import { workshop } from './workshop.ts';
import { service } from './service.ts';
import { claims } from './claims.ts';

/** The app's own text; the admin screens', the masters', the accounts screens' and the kit's are in admin.ts, masters.ts,
 * books.ts and kit.ts. */
export const core = {
  'error.title': 'Something went wrong',
  'error.body': 'This screen hit a problem. Try again, and if it keeps happening, tell your admin.',
  'error.reference': 'Reference: {id}',
  'error.retry': 'Try again',
  'state.failed': 'This could not be opened',
  'state.noAccess': 'You can’t open this',
  'state.notEditable': 'This can no longer be edited',
  'state.noSave': 'Your role can’t save this, so the form isn’t shown. Ask an admin if you need to.',
  'notFound.title': 'Page not found',
  'notFound.body': 'The page may have moved, or the link may be wrong.',
  'notFound.home': 'Go to the home page',
  'loading': 'Loading…',
  'browser.title': 'Please update your browser',
  'browser.body': 'RadCore needs Chrome or Edge 123, Safari 17.5 or Firefox 120, or newer. Your work is safe: update, then sign in again.',
  'offline.banner': "You're offline. What you've typed stays on this page, and saves are sent when you're back online.",
  'shell.skip': 'Skip to the main content',
  'shell.menu': 'Main menu',
  'shell.menuButton': 'Menu',
  'shell.signedInAs': 'Signed in as {name}',
  'shell.profile': 'Account menu for {name}',
  'theme.label': 'Theme',
  'theme.light': 'Light',
  'theme.dark': 'Dark',
  'theme.system': 'System',
  'shell.brand': 'Radboards',
  'crumb.label': 'You are here',
  'crumb.new': 'New',
  'crumb.detail': 'Details',
  'crumb.edit': 'Edit',
  'nav.home': 'Home',
  'nav.admin': 'Admin',
  'nav.accounts': 'Accounts',
  'nav.sales': 'Sales',
  'nav.stock': 'Inventory',
  'nav.crm': 'CRM',
  'nav.purchases': 'Purchase',
  'nav.dashboard': 'Dashboard',
  'nav.masters': 'Masters',
  'nav.workshop': 'Service',
  'nav.gst': 'GST',
  'menu.config': 'Configuration',
  'menu.reporting': 'Reporting',
  'menu.approvals': 'Approvals',
  'menu.more': 'More',
  'home.lede': 'Open an app. You see the ones your role can use.',
  'home.modules': 'Modules',
  'home.waiting': 'Waiting for you',
  'home.waiting.quotesDraft': 'Draft quotes to send',
  'home.waiting.ordersToDeliver': 'Confirmed orders to deliver',
  'home.waiting.invoicesDraft': 'Draft invoices to post',
  'home.waiting.deliveriesDraft': 'Draft deliveries to post',
  'home.waiting.purchaseOrdersToReceive': 'Purchase orders to receive',
  'home.waiting.billsToMatch': 'Purchase bills to match and post',
  'home.waiting.overrideOrder': 'Order overrides to decide',
  'home.waiting.overrideDelivery': 'Delivery overrides to decide',
  'home.waiting.overrideInvoice': 'Invoice overrides to decide',
  'home.waiting.creditNote': 'Credit notes to approve',
  'home.waiting.unitSwap': 'Serial corrections to approve',
  'home.waiting.purchaseOrder': 'Purchase orders to approve',
  'home.waiting.purchaseBill': 'Purchase bills to approve',
  'home.waiting.stockCount': 'Stock counts to approve',
  'home.waiting.stockAdjustment': 'Stock adjustments to approve',
  'home.waiting.expenseCash': 'Cash expenses to approve',
  'home.waiting.periodUnlock': 'Period unlocks to approve',
  'home.waiting.filingUndo': 'GST filing undos to approve',
  'home.waiting.priceList': 'Price changes to approve',
  'home.waiting.cashLimit': 'Cash payments over the limit to approve',
  'home.waiting.manualJournal': 'Manual journals to approve',
  'home.waiting.supplierPayment': 'Supplier payments over the limit to approve',
  'home.waiting.salaryChange': 'Salary changes to approve',
  'home.waiting.bankChange': 'Bank account changes to approve',
  'home.waiting.payrollMonth': 'Payroll months to approve',
  'home.waiting.openingBalances': 'Opening balances to approve',
  'approvals.title': 'Approvals',
  'approvals.lines': 'Lines',
  'approvals.lines.why': 'Why it needs approval',
  'approvals.lines.list': 'List price {price}',
  'approvals.lines.listGst': 'List price {price} with GST',
  'approvals.lines.cannotRead': 'You can’t see this document’s lines.',
  'approvals.all': 'All approvals',
  'approvals.intro': 'Everything waiting for your yes, oldest first. Review one to see what it changes and decide it.',
  'approvals.cannot': 'You can’t approve anything.',
  'approvals.none': 'Nothing is waiting.',
  'approvals.failed': 'Couldn’t load: {kind}. Reload the page to try again.',
  'approvals.col.what': 'Request',
  'approvals.col.amount': 'Amount',
  'approvals.col.actions': 'Actions',
  'approvals.open': 'Open',
  'approvals.open.for': 'Open: {kind}, request {n}, by {who}',
  'approvals.review': 'Review',
  'approvals.close': 'Close',
  'approvals.close.for': 'Close: {kind}, request {n}, by {who}',
  'approvals.section.overrideOrder': 'Order overrides · {count}',
  'approvals.section.overrideDelivery': 'Delivery overrides · {count}',
  'approvals.section.overrideInvoice': 'Invoice overrides · {count}',
  'approvals.section.creditNote': 'Credit notes · {count}',
  'approvals.section.unitSwap': 'Serial corrections · {count}',
  'approvals.section.purchaseOrder': 'Purchase orders · {count}',
  'approvals.section.purchaseBill': 'Purchase bills · {count}',
  'approvals.section.stockCount': 'Stock counts · {count}',
  'approvals.section.stockAdjustment': 'Stock adjustments · {count}',
  'approvals.section.expenseCash': 'Cash expenses · {count}',
  'approvals.section.cashLimit': 'Cash payments over the limit · {count}',
  'approvals.section.manualJournal': 'Manual journals · {count}',
  'approvals.section.supplierPayment': 'Supplier payments over the limit · {count}',
  'approvals.section.periodUnlock': 'Period unlocks · {count}',
  'approvals.section.filingUndo': 'GST filing undos · {count}',
  'approvals.section.priceList': 'Price changes · {count}',
  'approvals.section.salaryChange': 'Salary changes · {count}',
  'approvals.section.bankChange': 'Bank account changes · {count}',
  'approvals.section.payrollMonth': 'Payroll months · {count}',
  'approvals.section.openingBalances': 'Opening balances · {count}',
  'approvals.review.for': 'Review: {kind}, request {n}, by {who}',
  'approvals.elsewhere.approved': 'Someone else has approved this.',
  'approvals.elsewhere.rejected': 'Someone else has rejected this.',
  'approvals.elsewhere.gone': 'This is no longer waiting for approval.',
  'approvals.asked': 'Asked by {who}, {when}',
  'approvals.hidden': 'You don’t have the right to see these details.',
  'approvals.why.over_limit': 'Over the credit limit by {amount}',
  'approvals.why.no_credit': 'The customer has no credit',
  'approvals.why.below_cost': 'A line is priced below its cost of {amount} each, before GST',
  'approvals.why.no_credit.owing': 'No credit: the customer would owe {amount}',
  'approvals.why.refund': 'Counter refund of {amount}',
  'approvals.why.late': 'Past section 34’s limit',
  'approvals.fixed.purchaseOrder': 'At or above the limit of the person placing it',
  'approvals.fixed.purchaseBill': 'Above the price tolerance',
  'approvals.fixed.expenseCash': 'Cash past the day’s limit',
  'approvals.fixed.cashLimit': 'Cash past the day’s limit',
  'approvals.fixed.supplierPayment': 'Supplier paid past the day’s limit',
  'approvals.ref.overrideDelivery': 'order {ref}',
  'approvals.ref.creditNote': 'against invoice {ref}',
  'approvals.ref.purchaseBill': 'supplier’s invoice {ref}',
  'approvals.ref.expenseCash': 'supplier’s invoice {ref}',
  'approvals.doc.overrideOrder': 'Sales order',
  'approvals.doc.workshopBill': 'Workshop bill',
  'approvals.ref.overrideOrder': 'job {ref}',
  'approvals.doc.overrideDelivery': 'Delivery',
  'approvals.doc.overrideInvoice': 'Invoice',
  'approvals.doc.unitSwap': 'Serial correction',
  'approvals.doc.creditNote': 'Credit note',
  'approvals.doc.purchaseOrder': 'Purchase order',
  'approvals.doc.purchaseBill': 'Purchase bill',
  'approvals.doc.stockCount': 'Stock count',
  'approvals.doc.stockAdjustment': 'Stock adjustment',
  'approvals.doc.expenseCash': 'Cash expense',
  'approvals.doc.cashLimit': 'Cash entry',
  'approvals.doc.manualJournal': 'Manual journal',
  'approvals.doc.supplierPayment': 'Supplier payment',
  'approvals.doc.periodUnlock': 'Period unlock',
  'approvals.doc.filingUndo': 'Undo a filed return',
  'approvals.doc.priceList': 'Price list',
  'approvals.doc.salaryChange': 'Salary change',
  'approvals.doc.bankChange': 'Bank account change',
  'approvals.doc.payrollMonth': 'Payroll month',
  'approvals.doc.openingBalances': 'Opening balances',
  'home.waiting.overdue': 'Overdue jobs',
  'bell.label': 'Notifications',
  'bell.unread': 'unread',
  'bell.title': 'Your notifications',
  'bell.empty': 'Nothing yet. Alerts about your work will show here.',
  'bell.new': 'New',
  'bell.mark': 'Mark read',
  'bell.markOne': 'Mark read: {text}',
  'bell.markAll': 'Mark all read',
  'bell.allMarked': 'All your notifications are marked read',
  'bell.markFailed': 'Couldn’t mark that read. Try again.',
  'bell.more': 'Show more',
  'enrol.qrAlt': 'QR code to add RadCore to your authenticator app',
  'enrol.typeKey': 'Can’t scan it? Type this key into the app instead:',
  'error.refused': 'You can’t see this. Ask an admin if you need to.',
  'error.server': 'RadCore could not answer. Try again, and if it keeps happening, tell your admin.',
  'error.offline': 'RadCore could not be reached. Check the connection, then try again.',
  'auth.signOut': 'Sign out',
  'auth.signOutFailed': 'Couldn’t sign out: RadCore could not be reached. Check the connection, then try again.',
  'sessions.title': 'Where you’re signed in',
  'sessions.lastSeen': 'Last used {when}',
  'sessions.thisDevice': 'This device',
  'sessions.end': 'End',
  'sessions.endNamed': 'End the session on {device}',
  'sessions.ended': 'Ended the session on {device}',
  'sessions.more': 'Show more',
  'signIn.title': 'Sign in',
  'signIn.email': 'Email address',
  'signIn.password': 'Password',
  'signIn.submit': 'Sign in',
  'signIn.forgot': 'Forgot your password?',
  'signIn.expired': 'That took too long, so the sign-in was cancelled. Please sign in again.',
  'signIn.totpCode': 'Code from your authenticator app',
  'signIn.totpHint': 'The 6 digits the app shows now.',
  'signIn.recoveryCode': 'Recovery code',
  'signIn.recoveryHint': 'One of the recovery codes you saved when you set up the app. Each works once.',
  'signIn.verify': 'Continue',
  'signIn.useRecovery': 'Use a recovery code instead',
  'signIn.useApp': 'Use the authenticator app instead',
  'signIn.enrolIntro': 'Your role needs a second step at sign-in. Scan this code with an authenticator app, then enter the code it shows.',
  'signIn.enrolConfirm': 'Turn on and continue',
  'signIn.codesTitle': 'Save your recovery codes',
  'signIn.codesIntro': 'Save these recovery codes somewhere safe. Each one signs you in once if you lose your phone. They won’t be shown again.',
  'signIn.codesSaved': 'I’ve saved them, continue',
  'signedOut.title': 'You’ve been signed out',
  'signedOut.body': 'Sign in again to carry on. What you typed on this page is kept.',
  'invite.title': 'Set your password',
  'reset.title': 'Reset your password',
  'reset.intro': 'Enter your email address, and we’ll send you a link to set a new password.',
  'reset.send': 'Send the link',
  'reset.sent': 'If an account uses that address, a link is on its way. It works once, for a short time.',
  'reset.newTitle': 'Choose a new password',
  'reset.again': 'Ask for a new link.',
  'link.badInvite': 'This invite link doesn’t work. Ask your admin to send a new one.',
  'link.badReset': 'This reset link doesn’t work.',
  'link.done': 'Your password is set. You can sign in now.',
  'password.title': 'Change your password',
  'password.current': 'Current password',
  'password.new': 'New password',
  'password.rule': 'At least {min} characters. A long phrase is easiest to remember.',
  'password.set': 'Set password',
  'password.change': 'Change password',
  'password.changed': 'Your password is changed. Other devices signed out: {count}.',
  'password.changedShort': 'Password changed',
} as const;

// Spreading lets a later key silently replace an earlier one (TypeScript allows it), so index.test.ts checks that the
// catalogues share no key: a clash once put the account page's words on the admin Sessions page.
const en = { ...core, ...admin, ...agents, ...integrations, ...masters, ...itemHistory, ...books, ...bank, ...period, ...transfers, ...tds, ...tdsDeposits, ...vyapar, ...compare, ...expenses, ...expenseEntries, ...expenseForm, ...gst, ...collect, ...payments, ...sales, ...invoices, ...approvals, ...deliveries, ...creditNotes, ...testRides, ...bookings, ...quickBill, ...reports, ...inward, ...crm, ...find, ...ops, ...stock, ...purchases, ...purchaseBills, ...kit, ...dashboard, ...whatsapp, ...workshop, ...technicians, ...tasks, ...jobs, ...service, ...claims, ...counter, ...hr, ...hrTimeOff, ...hrStatutory, ...hrEmployees } as const;

export type MessageKey = keyof typeof en;
/** A worded status (RAD-208): the catalogue's words for `<prefix>.<status>`, or the code with its underscores read as spaces. */
export const wordedStatus = (prefix: string, status: string): string => {
  const key = `${prefix}.${status}`;
  return Object.hasOwn(en, key) ? t(key as MessageKey) : status.replaceAll('_', ' ');
};

/** The English text for `key`, with `{name}` placeholders filled from `vars`. */
/** A job's status in words (ADR-011 §2), for the technician screens. */
export const statusName = (status: string): string => {
  const key = `tech.status.${status}`;
  return Object.hasOwn(en, key) ? t(key as MessageKey) : status.replaceAll('_', ' ');
};

export function t(key: MessageKey, vars: Readonly<Record<string, string>> = {}): string {
  // Own keys only, so a placeholder named like an Object.prototype member ({constructor}) isn't filled from it.
  return en[key].replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(vars, name) ? vars[name]! : whole));
}
