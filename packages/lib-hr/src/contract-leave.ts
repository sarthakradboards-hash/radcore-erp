// Leave's contracts (ADR-014 §5, RAD-215): the types an admin sets, a person's balances and asks in My work, and the
// manager's or HR's decision. Contracts import only zod and lib-common (D5).
import { dateString, defineContract, idString } from '@radcore/lib-common';
import { z } from 'zod';

const read = { readOnly: true, isolation: 'read committed' } as const;
const write = { readOnly: false, isolation: 'read committed' } as const;
const name = () => z.string().trim().min(1, 'Enter a name').max(40);
const days = () => z.number().int().min(0).max(366);
const typeFields = { name: name(), paid: z.boolean(), daysAYear: days(), accrual: z.enum(['monthly', 'yearly']), carryCap: days(), encashed: z.boolean() };

/** GET /hr/leave-types: every type, for the ask form and the setup screen. */
export const listLeaveTypes = defineContract({
  method: 'GET', path: '/hr/leave-types', auth: 'session', perm: 'session:read', tx: read, input: z.object({}),
  output: z.object({ items: z.array(z.object({ id: idString(), ...typeFields, active: z.boolean() })) }),
});
/** POST /hr/leave-types (hr:setup). */
export const addLeaveType = defineContract({
  method: 'POST', path: '/hr/leave-types', auth: 'session', perm: 'hr:setup', tx: write, input: z.object(typeFields),
  output: z.object({ id: idString() }), errors: ['name_taken'],
});
/** PATCH /hr/leave-types/:id (hr:setup): a type is switched off, never deleted. */
export const updateLeaveType = defineContract({
  method: 'PATCH', path: '/hr/leave-types/:id', auth: 'session', perm: 'hr:setup', tx: write,
  input: z.object({ id: idString(), ...typeFields, active: z.boolean() }), output: z.object({}), errors: ['name_taken'],
});

const request = z.object({ id: idString(), type: z.string(), fromDay: dateString(), toDay: dateString(), half: z.boolean(), halves: z.number(),
  status: z.enum(['pending', 'approved', 'rejected']), note: z.string().nullable(), reason: z.string().nullable() });
/** GET /me/leave: the signed-in person's balances (`onHand`) (in halves of a day) and their asks. */
export const myLeave = defineContract({
  method: 'GET', path: '/me/leave', auth: 'session', perm: 'session:read', tx: read, input: z.object({}),
  output: z.object({ linked: z.boolean(), manages: z.boolean(), onHand: z.array(z.object({ typeId: idString(), name: z.string(), halves: z.number() })), requests: z.array(request) }),
});
/** POST /me/leave: ask for leave from one day to another, or a half day. */
export const askLeave = defineContract({
  method: 'POST', path: '/me/leave', auth: 'session', perm: 'session:read', tx: write,
  input: z.object({ typeId: idString(), fromDay: dateString(), toDay: dateString(), half: z.boolean(), note: z.string().trim().max(300).optional() })
    .refine((v) => v.toDay >= v.fromDay && (!v.half || v.toDay === v.fromDay), { message: 'Choose a last day on or after the first; a half day is one day', path: ['toDay'] }),
  output: z.object({ id: idString() }), errors: ['not_an_employee', 'leave_short', 'no_working_days', 'leave_overlaps'],
});

/** GET /hr/leave: the asks waiting for a decision the caller may make: all of them with leave:approve, else their team's. */
export const waitingLeave = defineContract({
  method: 'GET', path: '/hr/leave', auth: 'session', perm: 'session:read', tx: read, input: z.object({}),
  output: z.object({ items: z.array(request.extend({ employee: z.string() }).omit({ status: true, reason: true })) }),
});
/** POST /hr/leave/:id/decision: approve, or reject with a reason. Never your own. */
export const decideLeave = defineContract({
  method: 'POST', path: '/hr/leave/:id/decision', auth: 'session', perm: 'session:read', tx: write,
  input: z.object({ id: idString(), decision: z.enum(['approve', 'reject']), reason: z.string().trim().max(300).optional() })
    .refine((v) => v.decision === 'approve' || (v.reason ?? '') !== '', { message: 'Say why', path: ['reason'] }),
  output: z.object({}), errors: ['not_your_team', 'own_request', 'not_pending', 'leave_short', 'no_working_days', 'month_closed', 'day_marked'],
});

export const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
/** What a person's own weekly off can be set to: a day, or the company's again. */
export const OWN_OFF = [...WEEKDAYS, 'company'] as const;
/** GET /hr/employees/:id/time-off (D-090): the company's weekly off, this person's own by the day it starts (newest
 * first, null: none), and each leave type's days a year with this person's own, if any. */
export const timeOff = defineContract({
  method: 'GET', path: '/hr/employees/:id/time-off', auth: 'session', perm: 'employees:read', tx: read, input: z.object({ id: idString() }),
  output: z.object({ company: z.enum(WEEKDAYS), offs: z.array(z.object({ fromDay: dateString(), weekday: z.enum(OWN_OFF).nullable() })),
    leave: z.array(z.object({ typeId: idString(), name: z.string(), daysAYear: z.number(), own: z.number().nullable() })) }),
});
/** POST /hr/employees/:id/weekly-off: from a day on; the same day again corrects it. */
export const setWeeklyOff = defineContract({
  method: 'POST', path: '/hr/employees/:id/weekly-off', auth: 'session', perm: 'employees:write', tx: write,
  input: z.object({ id: idString(), fromDay: dateString().refine((d) => d >= '2020-01-01', 'Choose a date from 2020 on'), weekday: z.enum(OWN_OFF).nullable() }),
  output: z.object({}), errors: ['month_closed', 'own_time_off'],
});
/** POST /hr/employees/:id/leave-days: this person's days a year of a type; null goes back to the type's. */
export const setLeaveDays = defineContract({
  method: 'POST', path: '/hr/employees/:id/leave-days', auth: 'session', perm: 'employees:write', tx: write,
  input: z.object({ id: idString(), typeId: idString(), days: days().nullable() }), output: z.object({}), errors: ['own_time_off'],
});
