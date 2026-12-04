// Dates, India time and financial years (M1-02): "YYYY-MM-DD" and UTC ISO moments on the wire (ADR-001 §7a). No clock
// reads here (E3): time comes in through a Clock. "Today" is India's (UTC+05:30, no DST), never the device's (RC-204).
import { z } from 'zod';

const ZONE = 'Asia/Kolkata';

/** A real calendar date, "YYYY-MM-DD": 31 February and 29 February 2026 are refused (RC-168). */
export const dateString = () => z.iso.date({ error: 'Enter a real date as YYYY-MM-DD' });
export const momentString = () => z.iso.datetime({ error: 'Enter a moment in UTC, such as 2026-11-06T08:30:00Z' });

const DATE = dateString();
export const isRealDate = (s: string): boolean => DATE.safeParse(s).success;
function checkDate(s: string): void {
  if (!isRealDate(s)) throw new RangeError(`Not a real date: "${s}"`);
}

export interface Clock {
  now(): Date;
  today(): string; // India's, "YYYY-MM-DD"
}

/** Each call returns a fresh Date, so no caller can move the clock. */
export const clockFrom = (now: () => Date): Clock => ({
  now: () => new Date(now().getTime()),
  today: () => indiaDate(now()),
});

/** The server's time in the browser: the device clock corrected by its offset from the server (RC-204). */
export function serverClock(serverMoment: string, deviceAtReceipt: Date, deviceNow: () => Date): Clock {
  const offsetMs = toMoment(serverMoment).getTime() - deviceAtReceipt.getTime();
  return clockFrom(() => new Date(deviceNow().getTime() + offsetMs));
}

const indiaParts = new Intl.DateTimeFormat('en-IN', { timeZone: ZONE, year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const parts = (moment: Date) => {
  if (Number.isNaN(moment.getTime())) throw new RangeError('Not a valid moment');
  const p = Object.fromEntries(indiaParts.formatToParts(moment).map((x) => [x.type, x.value]));
  return { y: p['year'] ?? '', m: p['month'] ?? '', d: p['day'] ?? '', hh: p['hour'] ?? '', mi: p['minute'] ?? '' };
};
const MOMENT = momentString();
// A string must be a wire moment: `new Date("2026-11-07")` would quietly read a date as midnight UTC.
function toMoment(m: Date | string): Date {
  if (typeof m !== 'string') return m;
  if (!MOMENT.safeParse(m).success) throw new RangeError(`Not a moment in UTC: "${m}"`);
  return new Date(m);
}

/** The date in India at a moment: 2026-11-06T20:00:00Z is "2026-11-07". */
export function indiaDate(moment: Date | string): string {
  const { y, m, d } = parts(toMoment(moment));
  return `${y}-${m}-${d}`;
}

// A date-and-time field holds India wall time, "2026-11-07T15:30"; the wire a UTC moment (RC-204).
const LOCAL = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;

/** India wall time "2026-11-07T15:30" to the moment "2026-11-07T10:00:00.000Z". */
export function indiaTimeToMoment(local: string): string {
  const match = LOCAL.exec(local);
  if (!match?.[1] || !isRealDate(match[1])) throw new RangeError(`Not a date and time as YYYY-MM-DDTHH:mm: "${local}"`);
  return new Date(`${local}:00+05:30`).toISOString();
}

/** A moment to India wall time "YYYY-MM-DDTHH:mm", for a date-and-time field. */
export function momentToIndiaTime(moment: Date | string): string {
  const { y, m, d, hh, mi } = parts(toMoment(moment));
  return `${y}-${m}-${d}T${hh}:${mi}`;
}

// A financial year runs 1 April to 31 March; a period is a calendar month.
export type Span = { start: string; end: string; label: string };

const pad = (n: number, width = 2) => String(n).padStart(width, '0');
const ymd = (s: string) => {
  checkDate(s);
  return { y: Number(s.slice(0, 4)), m: Number(s.slice(5, 7)) };
};
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** The financial year of a date: 2026-11-07 is { start: "2026-04-01", end: "2027-03-31", label: "2026-27" }. */
export function financialYear(date: string): Span {
  const { y, m } = ymd(date);
  const first = m >= 4 ? y : y - 1;
  return { start: `${pad(first, 4)}-04-01`, end: `${pad(first + 1, 4)}-03-31`, label: `${pad(first, 4)}-${pad((first + 1) % 100)}` };
}

/** The month a date falls in: 2026-02-14 is { start: "2026-02-01", end: "2026-02-28", label: "2026-02" }. */
export function period(date: string): Span {
  const { y, m } = ymd(date);
  const label = `${pad(y, 4)}-${pad(m)}`;
  return { start: `${label}-01`, end: `${label}-${pad(lastDay(y, m))}`, label };
}

/** A date some whole days on, or back if negative: addDays("2026-02-28", 1) is "2026-03-01". Calendar days, no zone. */
export function addDays(date: string, days: number): string {
  checkDate(date);
  if (!Number.isInteger(days)) throw new RangeError(`Not a whole number of days: ${String(days)}`);
  const d = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)) + days));
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function periodsOf(fy: Span): Span[] {
  const { y } = ymd(fy.start);
  return Array.from({ length: 12 }, (_, i) => period(`${pad(i < 9 ? y : y + 1, 4)}-${pad(((i + 3) % 12) + 1)}-01`));
}

/** "2026-11-07" as "07-11-2026". */
export function formatDate(date: string): string {
  checkDate(date);
  return `${date.slice(8, 10)}-${date.slice(5, 7)}-${date.slice(0, 4)}`;
}

/** A moment in India time: 2026-11-07T10:00:00Z is "07-11-2026 15:30". */
export function formatMoment(moment: Date | string): string {
  const { y, m, d, hh, mi } = parts(toMoment(moment));
  return `${d}-${m}-${y} ${hh}:${mi}`;
}
