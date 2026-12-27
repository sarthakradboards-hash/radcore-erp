// Hiring (ADR-014 §2, RAD-212): openings, applicants and their stages, and "Hire", which makes the employee from the
// applicant in one save. Nothing is deleted (D-12). The handler masks phone and email without pii:read (the contract's pii()).
import { applicants, employees, hrTx, openings } from '@radcore/db/hr';
import { normaliseEmail, normalisePhone } from '@radcore/lib-common';
import { AppError, invitePerson, type Ctx } from '@radcore/lib-platform';
import { and, asc, desc, eq, inArray, ne } from 'drizzle-orm';
import type { z } from 'zod';
import type { addApplicant, addOpening, getEmployee, giveSignIn, hireApplicant, listApplicants, listOpenings, moveApplicant, setOpening } from '../contract.ts';
import { addPerson } from './employees.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;
const none = (what: string) => new AppError('not_found', `There is no such ${what}`);

/** GET /hr/openings. shortcut: not paged, a shop has a handful; page it if that ever passes a few hundred. */
export async function openingList(ctx: Ctx): Promise<Out<typeof listOpenings>> {
  return { openings: await hrTx(ctx).select({ id: openings.id, title: openings.title, open: openings.open }).from(openings)
    .orderBy(desc(openings.open), asc(openings.title), asc(openings.id)).limit(500) };
}

/** POST /hr/openings. */
export async function newOpening(ctx: Ctx, { title }: In<typeof addOpening>): Promise<Out<typeof addOpening>> {
  const [row] = await hrTx(ctx).insert(openings).values({ title }).returning({ id: openings.id });
  return { id: row?.id ?? '' };
}

/** PATCH /hr/openings/:id. */
export async function openOrClose(ctx: Ctx, { id, open }: In<typeof setOpening>): Promise<Out<typeof setOpening>> {
  if ((await hrTx(ctx).update(openings).set({ open }).where(eq(openings.id, id)).returning({ id: openings.id })).length === 0) throw none('opening');
  return {};
}

/** GET /hr/applicants. */
export async function applicantList(ctx: Ctx, { openingId }: In<typeof listApplicants>): Promise<Out<typeof listApplicants>> {
  const rows = await hrTx(ctx).select({ id: applicants.id, openingId: applicants.openingId, name: applicants.name, phone: applicants.phone,
    email: applicants.email, stage: applicants.stage, notes: applicants.notes, employeeId: applicants.employeeId }).from(applicants)
    .where(eq(applicants.openingId, openingId)).orderBy(asc(applicants.createdAt), asc(applicants.id)).limit(500);
  return { applicants: rows.map((r) => ({ ...r, stage: r.stage as Out<typeof listApplicants>['applicants'][number]['stage'] })) };
}

/** POST /hr/applicants: a phone in E.164 and an email in lower case, as the employee master keeps them. */
export async function newApplicant(ctx: Ctx, f: In<typeof addApplicant>): Promise<Out<typeof addApplicant>> {
  const tx = hrTx(ctx);
  // Shared, so a close at the same moment waits for this applicant or refuses them.
  const [opening] = await tx.select({ open: openings.open }).from(openings).where(eq(openings.id, f.openingId)).for('share');
  if (opening === undefined) throw none('opening');
  if (!opening.open) throw new AppError('opening_closed', 'This opening is closed');
  const [row] = await tx.insert(applicants).values({ openingId: f.openingId, name: f.name, notes: f.notes || null,
    phone: f.phone === undefined ? null : normalisePhone(f.phone) ?? null, email: f.email === undefined ? null : normaliseEmail(f.email) })
    .returning({ id: applicants.id });
  return { id: row?.id ?? '' };
}

/** PUT /hr/applicants/:id/stage: any stage but hired, from any but hired. */
export async function moveStage(ctx: Ctx, { id, stage }: In<typeof moveApplicant>): Promise<Out<typeof moveApplicant>> {
  const moved = await hrTx(ctx).update(applicants).set({ stage }).where(and(eq(applicants.id, id), ne(applicants.stage, 'hired'))).returning({ id: applicants.id });
  if (moved.length === 0) await hiredOrNone(ctx, id);
  return {};
}

async function hiredOrNone(ctx: Ctx, id: string): Promise<never> {
  const [a] = await hrTx(ctx).select({ stage: applicants.stage }).from(applicants).where(eq(applicants.id, id));
  throw a === undefined ? none('applicant') : new AppError('wrong_stage', 'This applicant has been hired already');
}

/** POST /hr/applicants/:id/hire: the applicant, locked, becomes an employee with their name and contact; hired, linked to them. */
export async function hire(ctx: Ctx, f: In<typeof hireApplicant>): Promise<Out<typeof hireApplicant>> {
  const tx = hrTx(ctx);
  const [a] = await tx.select().from(applicants).where(eq(applicants.id, f.id)).for('update');
  if (a === undefined) throw none('applicant');
  if (a.stage === 'hired' || a.stage === 'rejected') throw new AppError('wrong_stage', `This applicant is ${a.stage}`);
  if (f.managerId !== undefined && (await tx.select({ id: employees.id }).from(employees).where(and(eq(employees.id, f.managerId), eq(employees.active, true)))).length === 0) {
    throw new AppError('invalid_input', 'Choose the manager from the list', [{ path: ['managerId'], code: 'not_an_employee', message: 'Choose an employee' }]);
  }
  const { id } = await addPerson(ctx, { code: f.code, name: a.name, designation: f.designation, joinedOn: f.joinedOn });
  await tx.update(employees).set({ phone: a.phone, email: a.email, department: f.department || null, managerId: f.managerId ?? null, workState: f.workState })
    .where(eq(employees.id, id));
  await tx.update(applicants).set({ stage: 'hired', employeeId: id }).where(eq(applicants.id, a.id));
  return { id };
}

/** GET /hr/employees/:id. */
export async function employeeProfile(ctx: Ctx, { id }: In<typeof getEmployee>): Promise<Out<typeof getEmployee>> {
  const tx = hrTx(ctx);
  const [e] = await tx.select().from(employees).where(eq(employees.id, id));
  if (e === undefined) throw none('employee');
  const [manager] = e.managerId === null ? [] : await tx.select({ id: employees.id, name: employees.name }).from(employees).where(eq(employees.id, e.managerId));
  return { id: e.id, code: e.code, name: e.name, phone: e.phone, email: e.email, designation: e.designation, department: e.department,
    joinedOn: e.joinedOn, workState: e.workState, pan: e.pan, uan: e.uan, esicNumber: e.esicNumber, epsMember: e.epsMember, ptExempt: e.ptExempt,
    exit: e.exitOn === null || e.exitKind === null ? null : { kind: e.exitKind as 'resignation', lastDay: e.exitOn, reason: e.exitReason }, manager: manager ?? null, active: e.active, signIn: e.userId !== null };
}

/** The sign-in linked to an employee, or null (ADR-014 §2): lib-payroll's own_pay guard reads it. */
export async function signInOf(ctx: Ctx, id: string): Promise<string | null> {
  const [e] = await hrTx(ctx).select({ userId: employees.userId }).from(employees).where(eq(employees.id, id));
  if (e === undefined) throw none('employee');
  return e.userId;
}

/** POST /hr/employees/:id/sign-in (users:write): the user invite, in their name, linked to them under their lock. */
export async function signInFor(ctx: Ctx, { id, email, role }: In<typeof giveSignIn>): Promise<Out<typeof giveSignIn>> {
  const tx = hrTx(ctx);
  const [e] = await tx.select({ name: employees.name, userId: employees.userId }).from(employees).where(eq(employees.id, id)).for('update');
  if (e === undefined) throw none('employee');
  // Nobody links or unlinks their own sign-in (RC-034, ADR-014 §2).
  if (ctx.principal.kind === 'user' && ctx.principal.userId === e.userId) throw new AppError('own_account', 'You can’t change your own sign-in');
  if (e.userId !== null) throw new AppError('has_sign_in', 'This employee has a sign-in already');
  const { id: userId } = await invitePerson(ctx, { email, displayName: e.name, role });
  await tx.update(employees).set({ userId }).where(eq(employees.id, id));
  return { userId };
}

/** Employees' codes, names, work state and joining date by id, for payroll's screens and statutory rules. */
export async function namesOf(ctx: Ctx, ids: readonly string[]): Promise<Map<string, { code: string; name: string; workState: string | null; joinedOn: string | null; epsMember: boolean; ptExempt: boolean }>> {
  if (ids.length === 0) return new Map();
  const rows = await hrTx(ctx).select({ id: employees.id, code: employees.code, name: employees.name, workState: employees.workState, joinedOn: employees.joinedOn, epsMember: employees.epsMember, ptExempt: employees.ptExempt })
    .from(employees).where(inArray(employees.id, [...ids]));
  return new Map(rows.map((r) => [r.id, { code: r.code, name: r.name, workState: r.workState, joinedOn: r.joinedOn, epsMember: r.epsMember, ptExempt: r.ptExempt }]));
}

/** Employees' email addresses by id, for a message to the person only (the payslip email, RAD-238): left out when they have none. */
export async function emailsOf(ctx: Ctx, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await hrTx(ctx).select({ id: employees.id, email: employees.email }).from(employees).where(inArray(employees.id, [...ids]));
  return new Map(rows.flatMap((r) => (r.email === null || r.email.trim() === '' ? [] : [[r.id, r.email] as const])));
}
