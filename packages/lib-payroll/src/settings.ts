// The payroll month's rules (ADR-014 §6, D-14): admin settings with the standard defaults. A month copies these and the
// hr.* ones when it's first prepared, so it's always worked out and reversed on the rules it began with (RC-013).
import { defineSetting, linkMaxDays, type SettingDef } from '@radcore/lib-platform';
import { z } from 'zod';

export const MIN_BATCH = defineSetting('payroll.min_batch', z.number().int().min(1).max(50), 3, {
  label: 'Fewest payslips in a payment', description: 'Without pay-reading rights, a payment is recorded only with at least this many payslips, and never leaves fewer than this many unpaid, so a total doesn’t show one person’s pay. The Owner may also pay a month of one or two payslips, when that is fewer than this, even one they approved.',
  input: { kind: 'integer' } });

export const ENCASH_DIVISOR = defineSetting('payroll.encashment_divisor', z.number().int().min(26).max(31), 30, {
  label: 'Leave paid out at', description: 'A day of encashed leave is paid as the last basic divided by this many days.',
  input: { kind: 'integer' } });

export const PAYSLIP_LINK_DAYS = defineSetting('payroll.payslip_link_days', z.number().int().min(1).max(365), 7, {
  label: 'Payslip links last', description: 'How many days a link to a payslip stays open (never longer than any shared link may).',
  input: { kind: 'integer' },
  check: async (ctx, days) => {
    const most = ctx.settings.get(linkMaxDays);
    return days > most ? `At most ${most} days: no shared link lasts longer` : null;
  } });

/** This library's settings, for apps/api's catalogue (ADR-001 §8c). */
export const settings: readonly SettingDef<unknown>[] = [MIN_BATCH, ENCASH_DIVISOR, PAYSLIP_LINK_DAYS];
