// A job's deadlines (ADR-011 §8, W7, RAD-186), worked out when read from its moves and never stored. Pure: the caller
// gives the moments, so a test with the fake clock pins each rule.
//   - Diagnosis clock: from the job's last move into `diagnosis` (received) while it is there.
//   - Completion clock: from the last approval (`approval` to `repair`) while it is in `repair` or `parts`; time spent in
//     `parts` or `ready` doesn't count, and is added to the deadline. A new approval starts a new clock.
//   - No clock in `at_counter`, `quote` and `approval`, and none once `ready`.
const DAY_MS = 86_400_000;

export type Move = { from: string | null; to: string; at: Date };
export type Days = { diagnosis: number; repair: number };
export type ClockState = 'normal' | 'approaching' | 'at_risk' | 'overdue';
export type OpenBand = 'green' | 'amber' | 'red';

/** The moves of a job's history in order; an event that doesn't change its status (a reassignment, a note) is not one. */
export const movesOf = (events: readonly { fromStatus: string | null; toStatus: string; createdAt: Date }[]): Move[] =>
  events.filter((e) => e.fromStatus !== e.toStatus).map((e) => ({ from: e.fromStatus, to: e.toStatus, at: e.createdAt }));

/** The state for `left` ms of `allowed`: under 50% left approaching, under 20% at risk, past the deadline overdue. */
function stateOf(left: number, allowed: number): ClockState {
  if (left < 0) return 'overdue';
  if (left < allowed * 0.2) return 'at_risk';
  return left < allowed * 0.5 ? 'approaching' : 'normal';
}

/** The completion deadline as of `at`, from the moves so far (it must have an approval); the time in parts or ready is added. */
function completion(moves: readonly Move[], days: Days, at: Date): { deadline: number; allowed: number } | null {
  const i = moves.findLastIndex((m) => m.from === 'approval' && (m.to === 'repair' || m.to === 'parts'));
  const start = moves[i];
  if (start === undefined) return null;
  let paused = 0;
  let status = start.to;
  let since = start.at.getTime();
  for (const m of moves.slice(i + 1)) {
    if (status === 'parts' || status === 'ready') paused += m.at.getTime() - since;
    status = m.to;
    since = m.at.getTime();
  }
  if (status === 'parts' || status === 'ready') paused += at.getTime() - since;
  const allowed = days.repair * DAY_MS;
  return { deadline: start.at.getTime() + allowed + paused, allowed };
}

/** The clock a job is on right now, or null when none runs. */
export function clockOf(moves: readonly Move[], days: Days, now: Date):
  { kind: 'diagnosis' | 'completion'; dueAt: Date; leftMs: number; allowedMs: number; state: ClockState } | null {
  const last = moves.at(-1);
  if (last === undefined) return null;
  const clock = (kind: 'diagnosis' | 'completion', deadline: number, allowed: number) =>
    ({ kind, dueAt: new Date(deadline), leftMs: deadline - now.getTime(), allowedMs: allowed, state: stateOf(deadline - now.getTime(), allowed) });
  if (last.to === 'diagnosis') {
    const allowed = days.diagnosis * DAY_MS;
    return clock('diagnosis', last.at.getTime() + allowed, allowed);
  }
  if (last.to !== 'repair' && last.to !== 'parts') return null;
  const c = completion(moves, days, now);
  return c === null ? null : clock('completion', c.deadline, c.allowed);
}

/** How long a job has been open: from received to its closing (or now), in whole days, banded green to 7, amber 8 to 14, red over 14. */
export function daysOpen(moves: readonly Move[], now: Date): { days: number; band: OpenBand } | null {
  const received = moves.find((m) => m.to === 'diagnosis');
  if (received === undefined) return null;
  // Only the current close counts: a job reopened since it was closed is open again.
  const last = moves.at(-1);
  const closed = last !== undefined && ['handed_back', 'returned', 'cancelled'].includes(last.to) ? last : undefined;
  const days = Math.floor(((closed?.at ?? now).getTime() - received.at.getTime()) / DAY_MS);
  return { days, band: days <= 7 ? 'green' : days <= 14 ? 'amber' : 'red' };
}

/** A finished job's turnaround in whole days (received to first `ready`) and whether both deadlines held: the diagnosis
 * submitted in time and, if it was approved, the repair done by its deadline. Null until it is ready. */
export function turnaround(moves: readonly Move[], days: Days): { days: number; onTime: boolean } | null {
  const received = moves.find((m) => m.to === 'diagnosis');
  const r = moves.findIndex((m) => m.to === 'ready');
  const ready = moves[r];
  if (received === undefined || ready === undefined) return null;
  const submitted = moves.find((m) => m.from === 'diagnosis');
  const diagnosisOk = submitted === undefined || submitted.at.getTime() <= received.at.getTime() + days.diagnosis * DAY_MS;
  const c = completion(moves.slice(0, r), days, ready.at);
  return { days: Math.floor((ready.at.getTime() - received.at.getTime()) / DAY_MS), onTime: diagnosisOk && (c === null || ready.at.getTime() <= c.deadline) };
}
