// Payslips and the bank list (ADR-014 §9, RAD-218): a paid month's payslip is read through a link or printed, and its own
// person finds it in My work; accounts downloads the bank list. Like every contract file it imports only zod, lib-common and
// the platform's contracts (D5).
import { defineContract, idString, momentString, moneyString, pii, piiRecord, READ_TX as read, sessionContract } from '@radcore/lib-common';
import { linkToken, printContract } from '@radcore/lib-platform/contract';
import { z } from 'zod';

const monthString = () => z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/, 'Enter a month as YYYY-MM');

/** My own payslips for paid months, newest first (session:read: your own employee record only). */
export const myPayslips = sessionContract('GET', '/me/payslips', 'session:read', {
  input: z.object({}), output: z.object({ linked: z.boolean(), items: z.array(z.object({ id: idString(), month: monthString(), net: moneyString() })) }),
});

const link = z.object({ id: idString(), expiresAt: momentString(), revokedAt: momentString().nullable(), createdAt: momentString() });
/** A fresh link to my own payslip: its token is in `path`'s fragment, shown this once. */
export const sharePayslip = sessionContract('POST', '/me/payslips/:id/links', 'session:read', {
  storesAnswer: false, input: z.object({ id: idString() }),
  output: z.object({ id: idString(), token: z.string(), path: z.string(), expiresAt: momentString() }),
});
/** My payslip's links, newest first, with no tokens. */
export const listPayslipLinks = sessionContract('GET', '/me/payslips/:id/links', 'session:read', {
  input: z.object({ id: idString() }), output: z.object({ items: z.array(link) }),
});
/** Stops one of my payslip's links working, now. */
export const revokePayslipLink = sessionContract('DELETE', '/me/payslips/:id/links/:linkId', 'session:read', {
  input: z.object({ id: idString(), linkId: idString() }), output: z.object({}),
});

/** A payslip as the link shows it: the person's own figures, none of the employer's side. */
export const payslipView = z.object({
  month: monthString(), company: z.string().nullable(), code: z.string(), name: z.string(), paidDays: z.string(),
  basic: moneyString(), hra: moneyString(), otherAllowances: moneyString(), adjustment: moneyString({ signed: true }), encashment: moneyString(), adjustmentReason: z.string().nullable(),
  tds: moneyString(), advanceRecovered: moneyString(), pfEmployee: moneyString(), esicEmployee: moneyString(), pt: moneyString(),
  lwfEmployee: moneyString(), net: moneyString(),
});
/** A paid month's payslip, for whoever holds its link (`payroll.payslip`): view-only, each opening logged. */
export const viewPayslipLink = defineContract({
  method: 'POST', path: '/l/payslip', auth: 'link', action: 'payroll.payslip', rateLimit: 'token-link', perm: null, tx: read,
  input: z.object({ token: linkToken() }), output: payslipView,
});

/** A payslip's printout: pay:read's for anyone's, else only your own once its month is paid. */
export const printPayslip = printContract('/payroll/payslips/:id/pdf', 'session:read', 'payslips');

const pay = <T extends z.ZodType>(s: T) => pii(s, 'pay');
/** The transfer list for a month, to the latest approved account now (`paid` marks a payslip already in a payment): each person with an account, their account number, IFSC and net pay (none of nil pay),
 * and by name those left out for want of an account. Each account shown whole is logged as a look. */
export const bankList = sessionContract('GET', '/payroll/months/:id/bank-list', 'pay:read', {
  input: z.object({ id: idString() }), errors: ['wrong_status'],
  output: z.object({ month: monthString(), total: moneyString(),
    items: z.array(piiRecord('bank_accounts', z.object({ id: idString(), code: z.string(), name: z.string(), holder: pay(z.string()),
      accountNumber: pay(z.string()), ifsc: pay(z.string()), net: pay(moneyString()), paid: z.boolean() }))),
    skipped: z.array(z.object({ code: z.string(), name: z.string() })) }),
});

/** Where each of a month's payslip emails stands, by name: names of people paid are pay:read's (D-20, ADR-014 §9). `no_address`:
 * HR can add one, then send it again. */
export const payslipEmails = sessionContract('GET', '/payroll/months/:id/payslip-emails', 'pay:read', {
  input: z.object({ id: idString() }),
  output: z.object({ items: z.array(z.object({ id: idString(), employeeId: idString(), code: z.string(), name: z.string(), state: z.enum(['sent', 'waiting', 'no_address', 'unconfirmed', 'not_sent', 'no_mail_account', 'failed']), sentAt: momentString().nullable() })) }),
});
/** The same without names, for `payroll:pay` (D-20): how many were sent, are waiting, have no address, or could not be sent. */
export const payslipEmailCounts = sessionContract('GET', '/payroll/months/:id/payslip-email-counts', 'payroll:pay', {
  input: z.object({ id: idString() }), output: z.object({ sent: z.number().int(), waiting: z.number().int(), noAddress: z.number().int(), notSent: z.number().int() }),
});
/** Sends one paid payslip's email again, with a new link. `emailed_recently`: one was queued a few minutes ago (a second click). */
export const resendPayslip = sessionContract('POST', '/payroll/payslips/:id/email', 'pay:read', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['wrong_status', 'no_email', 'address_not_confirmed', 'emailed_recently'],
});

/** The address a payslip would go to, whole, for the person confirming it (payroll:approve, so never HR, who sets it; shown, so logged as a look). `signIn`: it is their sign-in's
 * address and needs no confirming. */
export const payslipAddress = sessionContract('GET', '/payroll/employees/:id/payslip-address', 'payroll:approve', {
  input: z.object({ id: idString() }),
  output: piiRecord('employees', z.object({ id: idString(), code: z.string(), name: z.string(), address: pay(z.string().nullable()), signIn: z.boolean() })),
});
/** Confirms the address that was on screen (payroll:approve): refused if it has changed since (`address_changed`). Only a confirmed address is mailed a payslip. */
export const confirmPayslip = sessionContract('POST', '/payroll/employees/:id/payslip-email/confirm', 'payroll:approve', {
  input: z.object({ id: idString(), address: z.string().max(254) }), output: z.object({}), errors: ['address_changed', 'has_sign_in'],
});
