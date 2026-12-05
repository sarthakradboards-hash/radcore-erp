// RAD-186 (ADR-011 §8): a job's deadlines, each rule pinned with the fake clock. Pure: no database.
import { clockOf, daysOpen, movesOf, turnaround } from '@radcore/lib-service';
import { fakeClock } from '@radcore/test-helpers';
import { describe, expect, it } from 'vitest';

const DAY = 86_400_000;
const days = { diagnosis: 2, repair: 2 };
const T0 = '2026-12-01T04:00:00Z';
type Step = [string | null, string, number];
/** A job's moves, each `after` ms from the one before. */
const history = (steps: Step[]) => {
  const clock = fakeClock(T0);
  return movesOf(steps.map(([fromStatus, toStatus, after]) => { clock.advance(after); return { fromStatus, toStatus, createdAt: clock.now() }; }));
};
const at = (ms: number) => new Date(Date.parse(T0) + ms);

describe('the diagnosis clock', () => {
  const received = history([[null, 'diagnosis', 0]]);
  it('runs from receiving, with the settings’ days to diagnose', () => {
    expect(clockOf(received, days, at(0))).toMatchObject({ kind: 'diagnosis', dueAt: at(2 * DAY), leftMs: 2 * DAY, state: 'normal' });
    expect(clockOf(received, { diagnosis: 5, repair: 2 }, at(0))?.dueAt).toEqual(at(5 * DAY));
  });
  it('is approaching under half the time left, at risk under a fifth, overdue past the deadline', () => {
    const state = (ms: number) => clockOf(received, days, at(ms))?.state;
    expect([state(0), state(DAY), state(DAY + 1), state(1.6 * DAY), state(1.6 * DAY + 1), state(2 * DAY), state(2 * DAY + 1)])
      .toEqual(['normal', 'normal', 'approaching', 'approaching', 'at_risk', 'at_risk', 'overdue']);
  });
  it('stops when the diagnosis is submitted: none in quote or approval, and a counter form has none', () => {
    const quoted = history([[null, 'diagnosis', 0], ['diagnosis', 'quote', DAY]]);
    expect(clockOf(quoted, days, at(5 * DAY))).toBeNull();
    expect(clockOf(history([['quote', 'approval', 0]]), days, at(0))).toBeNull();
    expect(clockOf([], days, at(0))).toBeNull();
  });
  it('is not moved by an event that is not a move (a reassignment)', () => {
    const events = [{ fromStatus: null, toStatus: 'diagnosis', createdAt: at(0) }, { fromStatus: 'diagnosis', toStatus: 'diagnosis', createdAt: at(DAY) }];
    expect(clockOf(movesOf(events), days, at(DAY))?.dueAt).toEqual(at(2 * DAY));
  });
});

describe('the completion clock', () => {
  const approved: Step[] = [[null, 'diagnosis', 0], ['diagnosis', 'quote', DAY], ['quote', 'approval', DAY], ['approval', 'repair', DAY]];
  it('runs from the approval, not from receiving, and not during the quote', () => {
    const moves = history(approved);
    expect(clockOf(moves, days, at(3 * DAY))).toMatchObject({ kind: 'completion', dueAt: at(5 * DAY), leftMs: 2 * DAY, state: 'normal' });
    expect(clockOf(moves, days, at(5 * DAY + 1))?.state).toBe('overdue');
  });
  it('is paused while parts are on order, the paused time added to the deadline', () => {
    const waiting = history([...approved, ['repair', 'parts', DAY / 2]]);
    // The time left stays the same however long the parts take.
    expect(clockOf(waiting, days, at(3.5 * DAY))?.leftMs).toBe(1.5 * DAY);
    expect(clockOf(waiting, days, at(9.5 * DAY))?.leftMs).toBe(1.5 * DAY);
    const back = history([...approved, ['repair', 'parts', DAY / 2], ['parts', 'repair', 3 * DAY]]);
    expect(clockOf(back, days, at(6.5 * DAY))).toMatchObject({ dueAt: at(8 * DAY), leftMs: 1.5 * DAY });
  });
  it('restarts on a new approval, whatever time the first one used', () => {
    const again = history([...approved, ['repair', 'quote', 1.5 * DAY], ['quote', 'approval', DAY], ['approval', 'repair', DAY]]);
    expect(clockOf(again, days, at(7.5 * DAY))).toMatchObject({ dueAt: at(8.5 * DAY), leftMs: DAY, state: 'normal' });
  });
  it('does not count the time spent ready, if the job goes back to repair', () => {
    const back = history([...approved, ['repair', 'ready', DAY / 2], ['ready', 'repair', 2 * DAY]]);
    expect(clockOf(back, days, at(5.5 * DAY))).toMatchObject({ dueAt: at(7 * DAY), leftMs: 1.5 * DAY });
  });
  it('starts on an approval that goes straight to parts, paused from that moment', () => {
    const straight = history([[null, 'diagnosis', 0], ['diagnosis', 'quote', DAY], ['quote', 'approval', DAY], ['approval', 'parts', DAY]]);
    expect(clockOf(straight, days, at(3 * DAY))).toMatchObject({ kind: 'completion', dueAt: at(5 * DAY), leftMs: 2 * DAY });
    expect(clockOf(straight, days, at(8 * DAY))?.leftMs).toBe(2 * DAY);
    const arrived = history([[null, 'diagnosis', 0], ['diagnosis', 'quote', DAY], ['quote', 'approval', DAY], ['approval', 'parts', DAY], ['parts', 'repair', 4 * DAY]]);
    expect(clockOf(arrived, days, at(8 * DAY))).toMatchObject({ dueAt: at(9 * DAY), leftMs: DAY });
  });
  it('stops at ready', () => {
    expect(clockOf(history([...approved, ['repair', 'ready', DAY]]), days, at(9 * DAY))).toBeNull();
  });
});

describe('days open and the turnaround', () => {
  it('bands days open green to 7, amber 8 to 14, red over 14, from receiving, and stops when closed', () => {
    const open = history([[null, 'diagnosis', 0]]);
    expect([0, 7, 8, 14, 15].map((d) => daysOpen(open, at(d * DAY + 1000))?.band)).toEqual(['green', 'green', 'amber', 'amber', 'red']);
    expect(daysOpen(open, at(10 * DAY))).toEqual({ days: 10, band: 'amber' });
    const closed = history([[null, 'diagnosis', 0], ['diagnosis', 'ready', DAY], ['ready', 'returned', DAY]]);
    expect(daysOpen(closed, at(40 * DAY))).toEqual({ days: 2, band: 'green' });
    expect(daysOpen([], at(0))).toBeNull();
    // Reopened after a close: open again, counting to now, not to the first close.
    const reopened = history([[null, 'diagnosis', 0], ['diagnosis', 'ready', DAY], ['ready', 'returned', DAY], ['returned', 'ready', 10 * DAY]]);
    expect(daysOpen(reopened, at(20 * DAY))).toEqual({ days: 20, band: 'red' });
    // Closed a second time: counted to that close.
    const closedAgain = history([[null, 'diagnosis', 0], ['diagnosis', 'ready', DAY], ['ready', 'returned', DAY], ['returned', 'ready', 10 * DAY], ['ready', 'handed_back', DAY]]);
    expect(daysOpen(closedAgain, at(40 * DAY))).toEqual({ days: 13, band: 'amber' });
  });
  const steps = (diagnosisAfter: number, repairAfter: number) => history([[null, 'diagnosis', 0], ['diagnosis', 'quote', diagnosisAfter], ['quote', 'approval', DAY],
    ['approval', 'repair', DAY], ['repair', 'ready', repairAfter]]);
  it('counts the whole days to ready, and is on time when both deadlines held', () => {
    expect(turnaround(steps(DAY, 2 * DAY), days)).toEqual({ days: 5, onTime: true });
    expect(turnaround(steps(2 * DAY + 1, DAY), days)).toMatchObject({ onTime: false });
    expect(turnaround(steps(DAY, 2 * DAY + 1), days)).toMatchObject({ onTime: false });
  });
  it('counts the time in parts as extra for the repair deadline', () => {
    const slow = history([[null, 'diagnosis', 0], ['diagnosis', 'quote', DAY], ['quote', 'approval', DAY], ['approval', 'repair', DAY], ['repair', 'parts', DAY],
      ['parts', 'repair', 5 * DAY], ['repair', 'ready', DAY]]);
    expect(turnaround(slow, days)?.onTime).toBe(true);
  });
  it('is none until the job is ready, and a job not repaired is judged on its diagnosis', () => {
    expect(turnaround(history([[null, 'diagnosis', 0]]), days)).toBeNull();
    expect(turnaround(history([[null, 'diagnosis', 0], ['diagnosis', 'ready', DAY]]), days)).toEqual({ days: 1, onTime: true });
    expect(turnaround(history([[null, 'diagnosis', 0], ['diagnosis', 'ready', 3 * DAY]]), days)).toEqual({ days: 3, onTime: false });
  });
});
