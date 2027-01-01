// lib-payroll's contracts (ADR-014 §3, RAD-213): salary history and bank details, each changed by maker-checker. D-20:
// every figure and account is pii('pay'), seen only with pay:read (admin, owner and HR, D-109); everyone else sees
// them masked. Like every contract file it imports only zod, lib-common and the platform's contracts (D5).
import { dateString, defineContract, idString, moneyString, pii, piiRecord } from '@radcore/lib-common';
import { approvalContracts } from '@radcore/lib-platform/contract';
import { z } from 'zod';

const read = { readOnly: true, isolation: 'read committed' } as const;
const write = { readOnly: false, isolation: 'read committed' } as const;
const status = z.enum(['pending', 'approved', 'rejected']);
const pay = <T extends z.ZodType>(s: T) => pii(s, 'pay');

/** A salary structure from a date; the one in force on a day is the latest approved on or before it. */
export const salaryRow = piiRecord('salary_history', z.object({
  id: idString(), fromDate: dateString(), basic: pay(moneyString()), hra: pay(moneyString()), otherAllowances: pay(moneyString()),
  pfOnFullBasic: z.boolean(), status,
}));
/** A bank account from a date. The list shows its last 4 digits only, even with pay:read (ADR-014 §3). */
export const bankRow = piiRecord('bank_accounts', z.object({
  id: idString(), fromDate: dateString(), holder: pay(z.string()), accountEnds: pay(z.string()), ifsc: pay(z.string()), status,
}));

/** An employee's salaries and bank accounts, newest first. */
export const getPay = defineContract({
  method: 'GET', path: '/payroll/employees/:id/pay', auth: 'session', perm: 'employees:read', tx: read,
  input: z.object({ id: idString() }),
  output: z.object({ salaries: z.array(salaryRow), banks: z.array(bankRow) }),
});

/** One account's whole number (pay:read), logged as a look. */
export const showAccount = defineContract({
  method: 'GET', path: '/payroll/bank-accounts/:id', auth: 'session', perm: 'pay:read', tx: read,
  input: z.object({ id: idString() }),
  output: piiRecord('bank_accounts', z.object({ id: idString(), accountNumber: pay(z.string()) })),
});

/** A new salary from a date, waiting for a second person's approval. A date already used is refused (`date_taken`):
 * a change is a new date, never a rewrite. */
export const proposeSalary = defineContract({
  method: 'POST', path: '/payroll/salaries', auth: 'session', perm: 'pay:write', tx: write,
  input: z.object({ employeeId: idString(), fromDate: dateString(), basic: moneyString(), hra: moneyString(),
    otherAllowances: moneyString(), pfOnFullBasic: z.boolean() }),
  output: z.object({ id: idString() }), errors: ['own_pay', 'date_taken', 'month_closed', 'pay_read_needed'],
});

/** A new bank account from a date, waiting for a second person's approval. */
export const proposeBank = defineContract({
  method: 'POST', path: '/payroll/bank-accounts', auth: 'session', perm: 'pay:write', tx: write,
  input: z.object({ employeeId: idString(), fromDate: dateString(), holder: z.string().trim().min(1, 'Enter the holder’s name').max(120),
    accountNumber: z.string().trim().regex(/^[0-9]{9,18}$/, 'Enter 9 to 18 digits'),
    ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter an IFSC like SBIN0001234') }),
  output: z.object({ id: idString() }), errors: ['own_pay', 'date_taken', 'pay_read_needed'],
});

export const salaryApproval = approvalContracts('salary-change', 'payroll:approve', ['month_closed', 'pay_read_needed', 'own_pay']);
export * from './contract-runs.ts';
export * from './contract-payslips.ts';
export * from './contract-statutory.ts';
export * from './contract-statutory-payments.ts';
export const bankApproval = approvalContracts('bank-change', 'payroll:approve', ['pay_read_needed', 'own_pay']);
