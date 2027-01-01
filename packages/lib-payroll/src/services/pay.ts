// Salary history and bank details (ADR-014 §3, RAD-213): a change is a new row from a date, proposed by one person
// with pay:write and approved by another with payroll:approve (maker-checker, RAD-38). Approving makes it count; nothing is ever rewritten.
import { roundMoney, sum } from '@radcore/lib-common';
import { bankAccounts, payrollMonths, payrollTx, salaryHistory } from '@radcore/db/payroll';
import { employeeProfile, signInOf } from '@radcore/lib-hr';
import { AppError, requestApproval, versionHash, type ApprovalSpec, type Ctx, aboutEach } from '@radcore/lib-platform';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import type { getPay, proposeBank, proposeSalary, showAccount } from '../contract.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;

/** A second live row on the same date is refused: a change is a new date, never an edit. */
async function newDate<T>(write: Promise<T>, index: string): Promise<T> {
  try {
    return await write;
  } catch (e) {
    if ((e as { cause?: { constraint?: string } }).cause?.constraint !== index) throw e;
    throw new AppError('date_taken', 'There is already a change from this date', [{ path: ['fromDate'], code: 'taken', message: 'Choose another date' }]);
  }
}

/** GET /payroll/employees/:id/pay: newest first; a bank account by its last 4 digits only. */
export async function payOf(ctx: Ctx, { id }: In<typeof getPay>): Promise<Out<typeof getPay>> {
  await employeeProfile(ctx, { id });
  const tx = payrollTx(ctx);
  const salaries = await tx.select({ id: salaryHistory.id, fromDate: salaryHistory.fromDate, basic: salaryHistory.basic, hra: salaryHistory.hra,
    otherAllowances: salaryHistory.otherAllowances, pfOnFullBasic: salaryHistory.pfOnFullBasic, status: salaryHistory.status })
    .from(salaryHistory).where(eq(salaryHistory.employeeId, id)).orderBy(desc(salaryHistory.fromDate), desc(salaryHistory.createdAt));
  const banks = await tx.select().from(bankAccounts).where(eq(bankAccounts.employeeId, id))
    .orderBy(desc(bankAccounts.fromDate), desc(bankAccounts.createdAt));
  return {
    salaries: salaries.map((s) => ({ ...s, status: s.status as 'pending' })),
    banks: banks.map((b) => ({ id: b.id, fromDate: b.fromDate, holder: b.holder, accountEnds: b.accountNumber.slice(-4), ifsc: b.ifsc,
      status: b.status as 'pending' })),
  };
}

/** GET /payroll/bank-accounts/:id (pay:read): the whole number, which the handler logs as a look. */
export async function accountNumberOf(ctx: Ctx, { id }: In<typeof showAccount>): Promise<Out<typeof showAccount>> {
  const [row] = await payrollTx(ctx).select({ id: bankAccounts.id, accountNumber: bankAccounts.accountNumber }).from(bankAccounts)
    .where(eq(bankAccounts.id, id));
  if (row === undefined) throw new AppError('not_found', 'Not found');
  return row;
}

// A rejected change frees its date for another (live_from null).
const decided = (table: typeof salaryHistory | typeof bankAccounts, status: 'approved' | 'rejected') => async (ctx: Ctx, id: string) => {
  // Nor does anyone approve a change to their own pay, whoever proposed it; rejecting it changes no pay.
  if (status === 'approved') {
    const [row] = await payrollTx(ctx).select({ employeeId: table.employeeId }).from(table).where(eq(table.id, id));
    if (row !== undefined) await notOwn(ctx, row.employeeId, 'You can’t approve a change to your own pay: another admin or the owner must');
  }
  // A month can close between the proposal and its approval: a salary then doesn't count (RC-098).
  if (table === salaryHistory && status === 'approved') {
    const [s] = await payrollTx(ctx).select({ fromDate: salaryHistory.fromDate }).from(salaryHistory).where(eq(salaryHistory.id, id));
    if (s !== undefined) await openMonth(ctx, s.fromDate);
  }
  await payrollTx(ctx).update(table).set(status === 'rejected' ? { status, liveFrom: null } : { status }).where(eq(table.id, id));
};

async function needsPay(ctx: Ctx): Promise<void> {
  if (!ctx.can('pay:read')) throw new AppError('pay_read_needed', 'You need pay-reading rights to propose or approve pay changes');
}

/** What the approver approves: the employee and the figures, exactly. */
export const salarySpec: ApprovalSpec = {
  kind: 'salary-change', table: 'salary_history', lockFirst: needsPay,
  alwaysTwo: true,
  async version(ctx, id, { forUpdate }) {
    const q = payrollTx(ctx).select().from(salaryHistory).where(eq(salaryHistory.id, id));
    const [s] = forUpdate ? await q.for('update') : await q;
    if (s === undefined || !ctx.can('pay:read')) return null; // D-20
    const e = await employeeProfile(ctx, { id: s.employeeId });
    return { employeeId: e.id, code: e.code, name: e.name, fromDate: s.fromDate, basic: s.basic, hra: s.hra,
      otherAllowances: s.otherAllowances, pfOnFullBasic: s.pfOnFullBasic };
  },
  async about(ctx, rows) {
    if (!ctx.can('pay:read')) return new Map();
    return aboutEach(rows, true, (version) => {
      const v = version as { name: string; fromDate: string; basic: string; hra: string; otherAllowances: string };
      return { name: v.name, date: v.fromDate, amount: roundMoney(sum([v.basic, v.hra, v.otherAllowances])) };
    });
  },
  approved: decided(salaryHistory, 'approved'),
  rejected: decided(salaryHistory, 'rejected'),
};

/** The account by its last 4 digits, with the whole number's hash, so approving approves exactly that number. */
export const bankSpec: ApprovalSpec = {
  kind: 'bank-change', table: 'bank_accounts', lockFirst: needsPay,
  alwaysTwo: true,
  async version(ctx, id, { forUpdate }) {
    const q = payrollTx(ctx).select().from(bankAccounts).where(eq(bankAccounts.id, id));
    const [b] = forUpdate ? await q.for('update') : await q;
    if (b === undefined || !ctx.can('pay:read')) return null; // D-20
    const e = await employeeProfile(ctx, { id: b.employeeId });
    return { employeeId: e.id, code: e.code, name: e.name, fromDate: b.fromDate, holder: b.holder, accountEnds: b.accountNumber.slice(-4),
      account: versionHash(b.accountNumber), ifsc: b.ifsc };
  },
  async about(ctx, rows) {
    if (!ctx.can('pay:read')) return new Map();
    return aboutEach(rows, true, (version) => {
      const v = version as { name: string; fromDate: string };
      return { name: v.name, date: v.fromDate };
    });
  },
  approved: decided(bankAccounts, 'approved'),
  rejected: decided(bankAccounts, 'rejected'),
};

/** Nobody proposes or approves a change to their own pay (ADR-014 §3). */
async function notOwn(ctx: Ctx, employeeId: string, refusal = 'You can’t change your own pay: someone else with pay rights must'): Promise<void> {
  const user = await signInOf(ctx, employeeId);
  if (ctx.principal.kind === 'user' && ctx.principal.userId === user) throw new AppError('own_pay', refusal);
}

/** A change dated into an approved or paid month is refused (ADR-014 §3, RC-098). */
async function openMonth(ctx: Ctx, fromDate: string): Promise<void> {
  const [closed] = await payrollTx(ctx).select({ id: payrollMonths.id }).from(payrollMonths)
    .where(and(eq(payrollMonths.month, fromDate.slice(0, 7)), eq(payrollMonths.kind, 'regular'), inArray(payrollMonths.status, ['approved', 'paid'])));
  if (closed !== undefined) throw new AppError('month_closed', `Payroll has closed ${fromDate.slice(0, 7)}: date this from a later month`);
}

/** POST /payroll/salaries: a pending salary from a date, sent for approval. */
export async function newSalary(ctx: Ctx, f: In<typeof proposeSalary>): Promise<Out<typeof proposeSalary>> {
  await needsPay(ctx);
  await notOwn(ctx, f.employeeId);
  await openMonth(ctx, f.fromDate);
  const [row] = await newDate(payrollTx(ctx).insert(salaryHistory).values({ ...f, liveFrom: f.fromDate }).returning({ id: salaryHistory.id }), 'ux_salary_history_date');
  if (row === undefined) throw new Error('the insert returned no row');
  await requestApproval(ctx, salarySpec, row.id);
  return row;
}

/** POST /payroll/bank-accounts: a pending account from a date, sent for approval. */
export async function newBank(ctx: Ctx, f: In<typeof proposeBank>): Promise<Out<typeof proposeBank>> {
  await needsPay(ctx);
  await notOwn(ctx, f.employeeId);
  const [row] = await newDate(payrollTx(ctx).insert(bankAccounts).values({ ...f, liveFrom: f.fromDate }).returning({ id: bankAccounts.id }), 'ux_bank_accounts_date');
  if (row === undefined) throw new Error('the insert returned no row');
  await requestApproval(ctx, bankSpec, row.id);
  return row;
}
