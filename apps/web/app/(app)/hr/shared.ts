// What the HR screens share (RAD-212): the refusals in the screens' words.
import { z } from 'zod';
import { ApiError } from '../../../lib/api-client.ts';
import { t } from '../../../lib/i18n/index.ts';

const CODES = ['month_closed', 'pay_read_needed', 'month_part_paid', 'statutory_paid', 'statutory_unchecked', 'prepare_stale', 'month_not_ended', 'month_not_open', 'month_not_approved', 'pay_short', 'reason_needed', 'same_person', 'batch_too_small', 'nothing_to_pay', 'not_money_account', 'own_advance', 'rules_unchecked', 'year_not_open', 'period_locked', 'month_filed', 'account_inactive', 'leave_short', 'no_working_days', 'leave_overlaps', 'name_taken', 'day_out_of_range', 'own_attendance', 'not_your_team', 'clocked_in', 'not_clocked_in', 'day_marked', 'not_an_employee', 'own_pay', 'own_time_off', 'date_taken', 'own_request', 'approver_too_new', 'version_changed', 'not_pending', 'opening_closed', 'code_taken', 'wrong_stage', 'own_account', 'exit_recorded', 'exit_before_joined', 'exit_needs_admin', 'exit_applied', 'no_exit', 'already_paid', 'has_sign_in', 'email_taken', 'role_not_grantable', 'rate_exists', 'on_leave', 'wrong_status', 'nothing_changed', 'owner_small_month'] as const;
export const HR_MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, t(`hr.err.${c}`)]));
/** A failed request in the screen's words: ours for a known refusal, else the server's, else offline. */
export const failure = (e: unknown): string =>
  (e instanceof ApiError ? HR_MESSAGES[e.code] ?? e.envelope.message : t('hr.err.offline'));
/** An empty box is left out, as the contract's optional field. */
export const optional = <S extends z.ZodType<unknown, string>>(s: S) => z.string().trim().transform((v) => (v === '' ? undefined : v)).pipe(s.optional());
