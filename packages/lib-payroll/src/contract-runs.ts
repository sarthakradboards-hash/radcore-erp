// lib-payroll's payroll month (ADR-014 §6, RAD-216): prepare, approve, reopen and pay, and advances. D-20: a payslip's
// figures are pii('pay'), seen only with pay:read; a month shows its count and total, and a batch only its count and total.
// Like every contract file it imports only zod, lib-common and the platform's contracts (D5).
import { dec, defineContract, idString, moneyString, pii, piiRecord } from '@radcore/lib-common';
import { approvalContracts } from '@radcore/lib-platform/contract';
import { z } from 'zod';

const read = { readOnly: true, isolation: 'read committed' } as const;
const write = { readOnly: false, isolation: 'read committed' } as const;
const pay = <T extends z.ZodType>(s: T) => pii(s, 'pay');
const monthString = () => z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/, 'Enter a month as YYYY-MM');
/** What posting an entry may refuse any caller (lib-accounts' ENGINE_ERRORS). */
const POSTING = ['year_not_open', 'period_locked', 'month_filed', 'account_inactive'] as const;

/** Someone a run left out for having no salary. */
const leftOut = z.object({ employeeId: idString(), name: z.string() });

/** The months so far, each with its count and total: for anyone who prepares, approves or pays payroll. */
export const listPayrollMonths = defineContract({
  method: 'GET', path: '/payroll/months', auth: 'session', perm: 'session:read', tx: read, input: z.object({}),
  output: z.object({ items: z.array(z.object({ id: idString(), month: monthString(), kind: z.enum(['regular', 'final']), who: z.string().nullable(), status: z.enum(['open', 'approved', 'paid']),
    count: z.number().int(), unpaidCount: z.number().int(), total: moneyString().nullable(), unpaidTotal: moneyString().nullable(),
    waits: z.boolean(), // an approval of it is asked and not yet decided
    ownerMayPay: z.boolean() })) }), // the caller may pay it by payMonthAsOwner
});

/** What would stop the month's approval, said before it's prepared: the pay rules, and each statutory row that is missing or
 * unconfirmed. No one's pay. */
export const payrollChecks = defineContract({
  method: 'GET', path: '/payroll/checks', auth: 'session', perm: 'pay:write', tx: read, input: z.object({ month: monthString() }),
  output: z.object({ rulesConfirmed: z.boolean(), missing: z.array(z.string()), noState: z.array(leftOut) }),
  errors: ['pay_read_needed'],
});

/** One employee's pay for the month. */
export const payslipRow = piiRecord('payslips', z.object({
  id: idString(), employeeId: idString(), code: z.string(), name: z.string(), paidDays: pay(z.string()),
  basic: pay(moneyString()), hra: pay(moneyString()), otherAllowances: pay(moneyString()),
  adjustment: pay(moneyString({ signed: true })), encashment: pay(moneyString()), adjustmentReason: pay(z.string().nullable()), tds: pay(moneyString()),
  advanceRecovered: pay(moneyString()), pfEmployee: pay(moneyString()), esicEmployee: pay(moneyString()), pt: pay(moneyString()),
  lwfEmployee: pay(moneyString()), pfEpf: pay(moneyString()), pfEps: pay(moneyString()), pfEdli: pay(moneyString()), pfAdmin: pay(moneyString()),
  esicEmployer: pay(moneyString()), lwfEmployer: pay(moneyString()), net: pay(moneyString()), paid: z.boolean(),
}));

/** A month with its payslips. */
export const getPayrollMonth = defineContract({
  method: 'GET', path: '/payroll/months/:id', auth: 'session', perm: 'pay:read', tx: read, input: z.object({ id: idString() }),
  // settlement: for a final month, what the person preparing it and the one approving it should know; null otherwise.
  output: z.object({ id: idString(), month: monthString(), kind: z.enum(['regular', 'final']), status: z.enum(['open', 'approved', 'paid']), payslips: z.array(payslipRow),
    settlement: z.object({ advanceLeft: moneyString(), overpaidDays: z.string() }).nullable() }),
});

/** Works out the month's payslips again (a month is redone until it's approved), then asks for a second person's approval.
 * TDS and adjustments are entered per person; an adjustment needs its reason. */
export const prepareMonth = defineContract({
  method: 'POST', path: '/payroll/months', auth: 'session', perm: 'pay:write', tx: write,
  input: z.object({ month: monthString(), inputs: z.array(z.object({ employeeId: idString(), tds: moneyString(), adjustment: moneyString({ signed: true }),
    reason: z.string().trim().max(300).optional() })).max(1000).optional() }),
  // id null: nobody had pay to work out, so no month was made.
  output: z.object({ id: idString().nullable(), count: z.number().int(), without: z.array(leftOut) }),
  errors: ['month_not_ended', 'month_not_open', 'pay_short', 'reason_needed', 'pay_read_needed'],
});

/** A leaver's final settlement (ADR-014 §10, RAD-219): a one-person `final` month paying to their last day, their leave paid out
 * as the rules say, and every advance still owed taken. Run again to change the TDS or adjustment, until it is approved; approving,
 * reopening and paying are the month's own. no_exit: no exit is recorded, or its last day hasn't passed. */
export const prepareFinal = defineContract({
  method: 'POST', path: '/payroll/finals', auth: 'session', perm: 'pay:write', tx: write,
  input: z.object({ employeeId: idString(), tds: moneyString().optional(), adjustment: moneyString({ signed: true }).optional(), reason: z.string().trim().max(300).optional() }),
  // advanceLeft: what of their advances the pay doesn't cover; it stays on Staff Advances as owed by them.
  // overpaidDays: days after their last day that paid regular months already covered; reported, never deducted on its own.
  output: z.object({ id: idString(), count: z.number().int(), without: z.array(leftOut), advanceLeft: moneyString(), overpaidDays: z.string() }),
  errors: ['no_exit', 'already_paid', 'month_not_open', 'pay_short', 'reason_needed', 'pay_read_needed'],
});

export const monthApproval = approvalContracts('payroll-month', 'payroll:approve', ['pay_read_needed', 'rules_unchecked', 'statutory_unchecked', 'prepare_stale', ...POSTING]);

/** An approved month goes back to open, with the reversal of its entry; a paid month never does. */
export const reopenMonth = defineContract({
  method: 'POST', path: '/payroll/months/:id/reopen', auth: 'session', perm: 'payroll:approve', tx: write,
  input: z.object({ id: idString(), reason: z.string().trim().min(1, 'Say why').max(500) }),
  output: z.object({}), errors: ['month_not_approved', 'month_part_paid', 'statutory_paid', ...POSTING],
});

/** Records a payment of some of an approved month's payslips (all that are left when none are named). */
export const payMonth = defineContract({
  method: 'POST', path: '/payroll/months/:id/payments', auth: 'session', perm: 'payroll:pay', tx: write,
  input: z.object({ id: idString(), accountId: idString(), payslipIds: z.array(idString()).min(1).max(1000).optional() }),
  output: z.object({ id: idString(), count: z.number().int(), total: moneyString() }),
  errors: ['month_not_approved', 'same_person', 'batch_too_small', 'nothing_to_pay', 'not_money_account', ...POSTING],
});

/** The Owner records all that is left of a month of one or two payslips (fewer than min_batch), even one they approved (RAD-278). The Owner
 * holds payroll:approve, not payroll:pay. */
export const payMonthAsOwner = defineContract({
  method: 'POST', path: '/payroll/months/:id/owner-payment', auth: 'session', perm: 'payroll:approve', tx: write,
  input: z.object({ id: idString(), accountId: idString() }),
  output: payMonth.output,
  errors: [...payMonth.errors, 'owner_small_month'],
});

/** An advance, recovered from later months at `perMonth` until it's cleared. */
export const giveAdvance = defineContract({
  method: 'POST', path: '/payroll/advances', auth: 'session', perm: 'payroll:pay', tx: write,
  input: z.object({ employeeId: idString(), amount: moneyString(), perMonth: moneyString(), accountId: idString() })
    .refine((a) => !moneyString().safeParse(a.perMonth).success || !moneyString().safeParse(a.amount).success || (dec(a.perMonth).gt(0) && dec(a.perMonth).lte(a.amount)), { path: ['perMonth'], error: 'Enter a monthly amount above 0 and no more than the advance' }),
  output: z.object({ id: idString() }),
  errors: ['own_advance', 'exit_recorded', 'not_money_account', ...POSTING],
});
