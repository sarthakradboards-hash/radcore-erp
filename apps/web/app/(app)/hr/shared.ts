// What the HR screens share (RAD-212): the refusals in the screens' words.
import { t } from '../../../lib/i18n/index.ts';

const CODES = ['code_taken', 'wrong_stage', 'has_sign_in', 'email_taken', 'role_not_grantable'] as const;
export const HR_MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, t(`hr.err.${c}`)]));
