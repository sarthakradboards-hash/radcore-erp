// The payroll month's rules (ADR-014 §6, D-14): admin settings with the standard defaults. A month copies these and the
// hr.* ones when it's first prepared, so it's always worked out and reversed on the rules it began with (RC-013).
import { defineSetting, type SettingDef } from '@radcore/lib-platform';
import { z } from 'zod';

export const MIN_BATCH = defineSetting('payroll.min_batch', z.number().int().min(1).max(50), 3, {
  label: 'Fewest payslips in a payment', description: 'Without pay-reading rights, a payment is recorded only with at least this many payslips, and never leaves fewer than this many unpaid, so a total doesn’t show one person’s pay.',
  input: { kind: 'integer' } });

/** This library's settings, for apps/api's catalogue (ADR-001 §8c). */
export const settings: readonly SettingDef<unknown>[] = [MIN_BATCH];
