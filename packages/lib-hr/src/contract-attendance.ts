// Attendance's contracts (ADR-014 §4, RAD-214): clock-in and out in My work, a month's register, a day's history and
// its corrections, and the holidays. Contracts import only zod and lib-common (D5).
import { dateString, defineContract, idString, momentString, principalOut } from '@radcore/lib-common';
import { z } from 'zod';

const read = { readOnly: true, isolation: 'read committed' } as const;
const write = { readOnly: false, isolation: 'read committed' } as const;
const month = () => z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month');
export const DAY_STATUSES = ['present', 'half_day', 'absent', 'leave', 'holiday', 'weekly_off'] as const;
const dayStatus = z.enum(DAY_STATUSES);

/** GET /me/clock: today's clock for the signed-in person's own employee; `linked` is false with no employee record. */
export const myClock = defineContract({
  method: 'GET', path: '/me/clock', auth: 'session', perm: 'session:read', tx: read, input: z.object({}),
  output: z.object({ linked: z.boolean(), clockIn: momentString().nullable(), clockOut: momentString().nullable(), late: z.boolean() }),
});

/** POST /me/clock: clock in, or out of the open clock-in, on the server's time. */
export const clock = defineContract({
  method: 'POST', path: '/me/clock', auth: 'session', perm: 'session:read', tx: write,
  input: z.object({ direction: z.enum(['in', 'out']) }), output: z.object({}),
  errors: ['not_an_employee', 'clocked_in', 'not_clocked_in', 'day_marked', 'on_leave'],
});

/** GET /hr/attendance: a month's totals for everyone (attendance:read), else for yourself and your team, 1,000 a page: `next` is the
 * code to ask `after`. Someone who left is there up to their last day's month. */
export const attendanceMonth = defineContract({
  method: 'GET', path: '/hr/attendance', auth: 'session', perm: 'session:read', tx: read, input: z.object({ month: month(), after: z.string().max(20).optional() }),
  output: z.object({ next: z.string().nullable(), items: z.array(z.object({
    id: idString(), code: z.string(), name: z.string(), present: z.number(), halfDay: z.number(), absent: z.number(),
    late: z.number(), weeklyOff: z.number(), holiday: z.number(), leave: z.number(),
    /** Half days lost to late marks: one each `hr.lates_per_half_day`. */
    lateHalfDays: z.number(),
  })) }),
});

/** GET /hr/attendance/days: one employee's month, day by day, each with its corrections. */
export const attendanceDays = defineContract({
  method: 'GET', path: '/hr/attendance/days', auth: 'session', perm: 'session:read', tx: read,
  input: z.object({ employeeId: idString(), month: month() }),
  output: z.object({ name: z.string(), mayCorrect: z.boolean(), days: z.array(z.object({
    day: dateString(), status: dayStatus, source: z.enum(['clock', 'hr', 'rule']), late: z.boolean(),
    clockIn: momentString().nullable(), clockOut: momentString().nullable(),
    corrections: z.array(z.object({ before: z.string().nullable(), after: z.string(), beforeLate: z.boolean().nullable(), afterLate: z.boolean(), reason: z.string(), by: principalOut, at: momentString() })),
  })) }),
});

/** POST /hr/attendance/corrections: HR (attendance:write) or the employee's manager sets a day, with a reason. */
export const correctDay = defineContract({
  method: 'POST', path: '/hr/attendance/corrections', auth: 'session', perm: 'session:read', tx: write,
  input: z.object({ employeeId: idString(), day: dateString(), status: dayStatus, late: z.boolean(), reason: z.string().trim().min(1, 'Say why').max(500) }),
  output: z.object({}), errors: ['not_your_team', 'own_attendance', 'day_out_of_range', 'month_closed', 'nothing_changed'],
});

/** GET /hr/holidays: a year's holidays. */
export const listHolidays = defineContract({
  method: 'GET', path: '/hr/holidays', auth: 'session', perm: 'session:read', tx: read, input: z.object({}),
  output: z.object({ items: z.array(z.object({ id: idString(), day: dateString(), name: z.string() })) }),
});

/** POST /hr/holidays (hr:setup). */
export const addHoliday = defineContract({
  method: 'POST', path: '/hr/holidays', auth: 'session', perm: 'hr:setup', tx: write,
  input: z.object({ day: dateString(), name: z.string().trim().min(1, 'Enter a name').max(80) }),
  output: z.object({ id: idString() }), errors: ['date_taken'],
});
