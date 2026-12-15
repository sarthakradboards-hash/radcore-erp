// Attendance's rules (ADR-014 §4, D-14): admin settings with the standard defaults, under settings:write.
import { defineSetting, type SettingDef } from '@radcore/lib-platform';
import { z } from 'zod';

const whole = (key: string, max: number, fallback: number, label: string, description: string) =>
  defineSetting(key, z.number().int().min(0).max(max), fallback, { label, description, input: { kind: 'integer' } });

export const SHIFT_START = defineSetting('hr.shift_start', z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'A time as HH:MM'), '09:30', {
  label: 'Shift starts at', description: 'The time a working day starts, as HH:MM in India time. Late marks count from it.', input: { kind: 'text' } });
export const LATE_AFTER = whole('hr.late_after_minutes', 240, 15, 'Late after (minutes)', 'A clock-in this many minutes after the shift starts is marked late.');
export const LATES_PER_HALF_DAY = whole('hr.lates_per_half_day', 31, 3, 'Late marks per half day', 'Each this many late marks in a month cost a half day. 0 means late marks cost nothing.');
export const HALF_DAY_BELOW = whole('hr.half_day_below_hours', 24, 4, 'Half day below (hours)', 'A day with fewer hours than this between clock-in and clock-out is a half day.');
export const CLOCK_CLOSE_HOURS = whole('hr.clock_close_hours', 24, 16, 'Clock-out closes after (hours)', 'A clock-out closes a clock-in up to this many hours old, so a night shift ends the next day.');
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
export const MISSING_OUT = defineSetting('hr.missing_out', z.enum(['present', 'half_day', 'absent']), 'half_day', {
  label: 'A day with no clock-out counts as', description: 'What a day is until someone corrects it, when a person clocked in and never out.',
  input: { kind: 'choice', choices: [{ value: 'half_day', label: 'Half day' }, { value: 'present', label: 'Present' }, { value: 'absent', label: 'Absent' }] } });
export const WEEKLY_OFF = defineSetting('hr.weekly_off', z.enum(DAYS), 'sunday', {
  label: 'Weekly off', description: 'The day of the week nobody works. Every other day is a working day.',
  input: { kind: 'choice', choices: DAYS.map((d) => ({ value: d, label: d[0]?.toUpperCase() + d.slice(1) })) } });
export const LEAVE_OVER_BALANCE = defineSetting('hr.leave_over_balance', z.enum(['refuse', 'unpaid']), 'refuse', {
  label: 'Leave over the balance', description: 'Refuse leave that goes past a person’s balance, or approve it with the extra days unpaid.',
  input: { kind: 'choice', choices: [{ value: 'refuse', label: 'Refuse it' }, { value: 'unpaid', label: 'Approve, the extra days unpaid' }] } });
export const WEEKLY_OFF_NEEDS_PRESENCE = defineSetting('hr.weekly_off_needs_presence', z.boolean(), true, {
  label: 'Weekly off paid only after a day worked', description: 'A weekly off is paid only in a week with a day present (RC-101). Off, every weekly off is paid.',
  input: { kind: 'yes_no' } });
export const RULES_CONFIRMED = defineSetting('hr.rules_confirmed', z.boolean(), false, {
  label: 'Pay rules checked', description: 'Set after the labour adviser has checked these rules and the pay settings. Until then no payroll month can be approved.',
  input: { kind: 'yes_no' } });
export const weekdayOf = (day: string): (typeof DAYS)[number] => DAYS[new Date(`${day}T00:00:00Z`).getUTCDay()] ?? 'sunday';

/** This library's settings, for apps/api's catalogue (ADR-001 §8c). */
export const settings: readonly SettingDef<unknown>[] = [SHIFT_START, LATE_AFTER, LATES_PER_HALF_DAY, HALF_DAY_BELOW, CLOCK_CLOSE_HOURS, MISSING_OUT, WEEKLY_OFF, WEEKLY_OFF_NEEDS_PRESENCE, RULES_CONFIRMED, LEAVE_OVER_BALANCE];
