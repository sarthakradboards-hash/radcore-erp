// lib-ops's route contracts (ADR-001 §6, §7a): routines and My work (RAD-192). Like every contract file it imports
// only zod and lib-common (D5), so the browser can load it.
import { dateString, idString, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

export const EVERY = ['daily', 'weekly', 'monthly'] as const;

const routine = z.object({ id: idString(), title: z.string(), assignee: idString(), assigneeName: z.string().nullable(),
  every: z.enum(EVERY), onDay: z.number().nullable(), startsOn: dateString(), active: z.boolean() });

/** Every routine, active first. Not paged: a business keeps tens of them. */
export const listRoutines = sessionContract('GET', '/ops/routines', 'routines:setup', { input: z.object({}),
  output: z.object({ items: z.array(routine) }) });

/** The active people a routine may be given to: those who see tasks. */
export const listRoutineHolders = sessionContract('GET', '/ops/routines/holders', 'routines:setup', { input: z.object({}),
  output: z.object({ items: z.array(z.object({ id: idString(), displayName: z.string() })) }) });

/** A routine: `onDay` is the ISO weekday (1 Monday … 7 Sunday) for weekly and the day of the month for monthly, which
 * falls on a short month's last day; daily has none. */
export const addRoutine = sessionContract('POST', '/ops/routines', 'routines:setup', {
  input: z.object({ title: z.string().trim().min(1, 'Enter what is to be done').max(200), assignee: idString(),
    every: z.enum(EVERY), onDay: z.number().int().nullable().default(null), startsOn: dateString() })
    .refine((r) => (r.every === 'daily' ? r.onDay === null : r.onDay !== null && r.onDay >= 1 && r.onDay <= (r.every === 'weekly' ? 7 : 31)),
      { path: ['onDay'], error: 'Choose the day' }),
  output: z.object({ id: idString() }), errors: ['unknown_person'],
});

/** Pauses or resumes a routine; its past tasks stay. */
export const setRoutineActive = sessionContract('PATCH', '/ops/routines/:id', 'routines:setup', {
  input: z.object({ id: idString(), active: z.boolean() }), output: z.object({}),
});

/** The signed-in person's open tasks, oldest due first; `overdue` is worked out when it's read. */
export const myWork = sessionContract('GET', '/my-work', 'tasks:read', { input: z.object({}),
  output: z.object({ items: z.array(z.object({ id: idString(), title: z.string(), status: z.enum(['todo', 'doing', 'done']),
    dueOn: dateString().nullable(), overdue: z.boolean() })) }) });

/** Ticks a task done. Ticking one already done is not an error. */
export const tickTask = sessionContract('POST', '/tasks/:id/done', 'tasks:write', { input: z.object({ id: idString() }),
  output: z.object({}) });
