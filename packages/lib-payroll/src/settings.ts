// The payroll month's rules (ADR-014 §6, D-14): admin settings with the standard defaults. A month copies these and the
// hr.* ones when it's first prepared, so it's always worked out and reversed on the rules it began with (RC-013).
import { defineSetting, type SettingDef } from '@radcore/lib-platform';
import { z } from 'zod';

export const DAY_BASIS = defineSetting('payroll.day_basis', z.number().int().min(0).max(31), 0, {
  label: 'Days a month is paid over', description: 'Each paid day earns 1 of this many days of the salary. 0 means the month’s calendar days.',
  input: { kind: 'integer' } });
export const MIN_BATCH = defineSetting('payroll.min_batch', z.number().int().min(1).max(50), 3, {
  label: 'Fewest payslips in a payment', description: 'Without pay-reading rights, a payment is recorded only with at least this many payslips, and never leaves fewer than this many unpaid, so a total doesn’t show one person’s pay.',
  input: { kind: 'integer' } });

export const STATUTORY_CONFIRMED = defineSetting('payroll.statutory_confirmed', z.boolean(), false, {
  label: 'Statutory deductions handled', description: 'PF, ESIC, professional tax and LWF are not worked out yet. Until they are, set this only if they are handled outside, or no month can be approved.',
  input: { kind: 'yes_no' } });

/** This library's settings, for apps/api's catalogue (ADR-001 §8c). */
export const settings: readonly SettingDef<unknown>[] = [DAY_BASIS, MIN_BATCH, STATUTORY_CONFIRMED];
