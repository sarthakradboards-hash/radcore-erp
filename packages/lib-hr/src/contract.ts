// The hr module's contracts (ADR-001 §6, §7a). Like every contract file it imports only zod and lib-common (D5), so the
// browser can load it. RAD-92 (M2-14): the basic employee master. An employee is switched off, never deleted (ADR-005
// §3, D-12). The phone and email are personal data: masked for a principal without pii:read, and each record shown
// unmasked is logged as a look at that employee (ADR-005 §7c, RAD-40). Pay comes with payroll (M6-03).
import {
  dateString, defineContract, emailString, idString, listInput, listOf, panString, phoneString, pii, piiRecord, searchText, stateCodeString,
} from '@radcore/lib-common';
import { z } from 'zod';

const read = { readOnly: true, isolation: 'read committed' } as const;
const write = { readOnly: false, isolation: 'read committed' } as const;

/** A short code people type and print: letters, digits and `-`, kept as typed, unique whatever its case. */
const employeeCode = () => z.string().trim().min(1, 'Enter a code').max(20)
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/, 'Use letters, digits and -');
const employeeName = () => z.string().trim().min(1, 'Enter a name').max(120);
const designation = () => z.string().trim().max(80);
const status = z.enum(['active', 'inactive']);

/** An employee as a screen sees one. */
export const employee = piiRecord('employees', z.object({
  id: idString(), code: z.string(), name: z.string(),
  phone: pii(z.string().nullable(), 'last4'), email: pii(z.string().nullable()),
  designation: z.string().nullable(), joinedOn: z.string().nullable(), active: z.boolean(),
}));

/** Employees a page at a time, by code: searched by code or name, filtered by active or switched off. */
export const listEmployees = defineContract({
  method: 'GET', path: '/hr/employees', auth: 'session', perm: 'employees:read', tx: read,
  input: listInput(z.object({ search: searchText().optional(), status: status.optional() })),
  output: listOf(employee),
});

/** A new employee. code_taken: another has this code, whatever its case or spacing. */
export const addEmployee = defineContract({
  method: 'POST', path: '/hr/employees', auth: 'session', perm: 'employees:write', tx: write,
  input: z.object({ code: employeeCode(), name: employeeName(), phone: phoneString().optional(),
    email: emailString().optional(), designation: designation().optional(), joinedOn: dateString().optional() }),
  output: z.object({ id: idString() }), errors: ['code_taken'],
});

/** The code to offer for a new employee: one past the highest of the shape most codes use, or null. A suggestion only:
 * addEmployee still refuses a code that is taken. */
export const suggestEmployeeCode = defineContract({
  method: 'GET', path: '/hr/employee-code', auth: 'session', perm: 'employees:write', tx: read,
  input: z.object({}), output: z.object({ code: z.string().nullable() }),
});

/** An employee's details changed, or switched off or on. A field left out is kept; `null` clears an optional one. A
 * screen that shows a masked value leaves it out, so it never saves the mask (ADR-001 §7a). */
export const updateEmployee = defineContract({
  method: 'PATCH', path: '/hr/employees/:id', auth: 'session', perm: 'employees:write', tx: write,
  input: z.object({ id: idString(), code: employeeCode().optional(), name: employeeName().optional(),
    phone: phoneString().nullable().optional(), email: emailString().nullable().optional(),
    designation: designation().nullable().optional(), joinedOn: dateString().nullable().optional(),
    workState: stateCodeString().nullable().optional(), pan: panString().nullable().optional(),
    uan: z.string().regex(/^[0-9]{12}$/, 'A UAN is 12 digits').nullable().optional(),
    esicNumber: z.string().regex(/^[0-9]{10,17}$/, 'An ESIC number is 10 to 17 digits').nullable().optional(),
    epsMember: z.boolean().optional(), ptExempt: z.boolean().optional(), active: z.boolean().optional() }),
  output: z.object({}), errors: ['code_taken'],
});

// Hiring (ADR-014 §2, RAD-212): openings, the people who apply, and "Hire", which makes the employee.
const STAGES = ['applied', 'interview', 'offer', 'hired', 'rejected'] as const;
const opening = z.object({ id: idString(), title: z.string(), open: z.boolean() });

/** Every opening, open ones first, then by title. */
export const listOpenings = defineContract({
  method: 'GET', path: '/hr/openings', auth: 'session', perm: 'employees:read', tx: read,
  input: z.object({}), output: z.object({ openings: z.array(opening) }),
});
/** A new opening, open. */
export const addOpening = defineContract({
  method: 'POST', path: '/hr/openings', auth: 'session', perm: 'employees:write', tx: write,
  input: z.object({ title: z.string().trim().min(1, 'Enter a title').max(80) }), output: z.object({ id: idString() }),
});
/** An opening closed, or opened again. */
export const setOpening = defineContract({
  method: 'PATCH', path: '/hr/openings/:id', auth: 'session', perm: 'employees:write', tx: write,
  input: z.object({ id: idString(), open: z.boolean() }), output: z.object({}),
});

/** An applicant as a screen sees one: phone and email masked without pii:read. */
export const applicant = piiRecord('applicants', z.object({
  id: idString(), openingId: idString(), name: z.string(), phone: pii(z.string().nullable(), 'last4'), email: pii(z.string().nullable()),
  stage: z.enum(STAGES), notes: z.string().nullable(), employeeId: idString().nullable(),
}));
/** An opening's applicants, oldest first (at most 500). */
export const listApplicants = defineContract({
  method: 'GET', path: '/hr/applicants', auth: 'session', perm: 'employees:read', tx: read,
  input: z.object({ openingId: idString() }), output: z.object({ applicants: z.array(applicant) }),
});
/** Someone applying to an opening, at `applied`. */
export const addApplicant = defineContract({
  method: 'POST', path: '/hr/applicants', auth: 'session', perm: 'employees:write', tx: write,
  input: z.object({ openingId: idString(), name: employeeName(), phone: phoneString().optional(), email: emailString().optional(),
    notes: z.string().trim().max(1000).optional() }),
  output: z.object({ id: idString() }), errors: ['opening_closed'],
});
/** An applicant moved to another stage; only "Hire" makes one hired, and a hired one stays so (`wrong_stage`). */
export const moveApplicant = defineContract({
  method: 'PUT', path: '/hr/applicants/:id/stage', auth: 'session', perm: 'employees:write', tx: write,
  input: z.object({ id: idString(), stage: z.enum(['applied', 'interview', 'offer', 'rejected']) }),
  output: z.object({}), errors: ['wrong_stage'],
});
/** "Hire": the employee made from the applicant in one save, with their name, phone and email. It sets no salary and no
 * sign-in (ADR-014 §2, RC-094). `workState` is the GST state code of where they work (for PT and LWF). */
export const hireApplicant = defineContract({
  method: 'POST', path: '/hr/applicants/:id/hire', auth: 'session', perm: 'employees:write', tx: write,
  input: z.object({ id: idString(), code: employeeCode(), joinedOn: dateString(), designation: designation().min(1, 'Enter a designation'),
    department: z.string().trim().max(80).optional(), managerId: idString().optional(),
    workState: stateCodeString() }),
  output: z.object({ id: idString() }), errors: ['code_taken', 'wrong_stage'],
});

/** One employee's profile: phone and email masked without pii:read; whether they have a sign-in. */
export const getEmployee = defineContract({
  method: 'GET', path: '/hr/employees/:id', auth: 'session', perm: 'employees:read', tx: read,
  input: z.object({ id: idString() }),
  output: piiRecord('employees', z.object({
    id: idString(), code: z.string(), name: z.string(), phone: pii(z.string().nullable(), 'last4'), email: pii(z.string().nullable()),
    designation: z.string().nullable(), department: z.string().nullable(), joinedOn: z.string().nullable(), workState: z.string().nullable(),
    pan: pii(z.string().nullable()), uan: pii(z.string().nullable()), esicNumber: pii(z.string().nullable()),
    epsMember: z.boolean(), ptExempt: z.boolean(),
    exit: z.object({ kind: z.enum(['resignation', 'termination']), lastDay: dateString(), reason: z.string().nullable() }).nullable(),
    manager: z.object({ id: idString(), name: z.string() }).nullable(), active: z.boolean(), signIn: z.boolean(), userId: idString().nullable(),
  })),
});

/** Gives an employee a sign-in through the user invite (users:write, ADR-014 §2): the invite is emailed, and the account is
 * linked to them. has_sign_in: they have one already. */
export const giveSignIn = defineContract({
  method: 'POST', path: '/hr/employees/:id/sign-in', auth: 'session', perm: 'users:write', tx: write,
  input: z.object({ id: idString(), email: emailString(), role: z.string().regex(/^[a-z][a-z_]{1,31}$/, 'Choose a role') }),
  output: z.object({ userId: idString() }), errors: ['own_account', 'has_sign_in', 'email_taken', 'role_not_grantable'],
});
/** Records an exit (ADR-014 §10, RAD-219): a resignation or termination and the last working day. The sign-in goes off and the
 * person is switched off the day after that day, here if it is past or by the nightly job. exit_recorded: one is already. */
export const recordExit = defineContract({
  method: 'POST', path: '/hr/employees/:id/exit', auth: 'session', perm: 'employees:write', tx: write,
  input: z.object({ id: idString(), kind: z.enum(['resignation', 'termination']), lastDay: dateString(), reason: z.string().trim().max(300).optional() }),
  output: z.object({ applied: z.boolean() }), errors: ['exit_recorded', 'exit_before_joined', 'own_account', 'exit_needs_admin'],
});
/** Takes a recorded exit back, or (with a new one recorded after) corrects it, until it has taken effect. no_exit: none is recorded;
 * exit_applied: the person is already switched off. */
export const withdrawExit = defineContract({
  method: 'POST', path: '/hr/employees/:id/exit/withdraw', auth: 'session', perm: 'employees:write', tx: write,
  input: z.object({ id: idString() }), output: z.object({}), errors: ['no_exit', 'exit_applied', 'own_account', 'exit_needs_admin'],
});
export * from './contract-attendance.ts';
export * from './contract-leave.ts';
