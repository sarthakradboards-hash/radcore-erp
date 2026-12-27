// Where an employee's payslip is emailed (ADR-014 §9, D-20, RAD-238). HR sets `employees.email`, so on its own it is not trusted: an
// employee with a sign-in gets it at that sign-in's address (linked only under users:write); otherwise at `email`, but only while it
// equals `payslip_email`, the copy someone with pay:read confirmed. A later change by HR, a hire or an import makes them differ and
// nothing is sent until it's confirmed again. Callers compare at the moment of sending.
import { employees, hrTx } from '@radcore/db/hr';
import { AppError, userEmailsOf, type Ctx } from '@radcore/lib-platform';
import { eq, inArray } from 'drizzle-orm';

export type PayslipAddress = { to: string | null; unconfirmed: boolean };

/** Per employee: the address to send to now, or null with whether there is an email that isn't confirmed. */
export async function payslipAddresses(ctx: Ctx, ids: readonly string[]): Promise<Map<string, PayslipAddress>> {
  if (ids.length === 0) return new Map();
  const rows = await hrTx(ctx).select({ id: employees.id, userId: employees.userId, email: employees.email, confirmed: employees.payslipEmail })
    .from(employees).where(inArray(employees.id, [...ids]));
  const signIns = await userEmailsOf(ctx, rows.flatMap((r) => (r.userId === null ? [] : [r.userId])));
  return new Map(rows.map((r): [string, PayslipAddress] => {
    if (r.userId !== null) return [r.id, { to: signIns.get(r.userId) ?? null, unconfirmed: false }];
    const email = r.email?.trim() ?? '';
    if (email === '') return [r.id, { to: null, unconfirmed: false }];
    return r.confirmed === r.email ? [r.id, { to: email, unconfirmed: false }] : [r.id, { to: null, unconfirmed: true }];
  }));
}

/** What a person confirming sees: the address on file, whole. Someone with a sign-in needs no confirming. */
export async function payslipAddressView(ctx: Ctx, id: string) {
  const [e] = await hrTx(ctx).select({ id: employees.id, code: employees.code, name: employees.name, email: employees.email, userId: employees.userId })
    .from(employees).where(eq(employees.id, id));
  if (e === undefined) throw new AppError('not_found', 'There is no such employee');
  const [signIn] = e.userId === null ? [] : [...(await userEmailsOf(ctx, [e.userId])).values()];
  return { id: e.id, code: e.code, name: e.name, address: signIn ?? e.email, signIn: e.userId !== null };
}

/** Confirms the address that was on screen. Refused if `email` has changed since (`address_changed`), so what was seen is what is trusted. */
export async function confirmPayslipAddress(ctx: Ctx, id: string, address: string): Promise<void> {
  const tx = hrTx(ctx);
  const [e] = await tx.select({ email: employees.email, userId: employees.userId }).from(employees).where(eq(employees.id, id)).for('update');
  if (e === undefined) throw new AppError('not_found', 'There is no such employee');
  if (e.userId !== null) throw new AppError('has_sign_in', 'This person has a sign-in, so their payslip goes to that address: nothing to confirm');
  if (e.email === null || e.email !== address) throw new AppError('address_changed', 'This address has changed since you saw it: review it again');
  await tx.update(employees).set({ payslipEmail: address }).where(eq(employees.id, id));
}
