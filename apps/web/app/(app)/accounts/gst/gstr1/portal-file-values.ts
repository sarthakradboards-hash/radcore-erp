// The portal file's refusals in words (RAD-169 on RAD-163's getGstr1File; ADR-010 §10).
import { t } from '../../../../../lib/i18n/index.ts';

const CODES = ['gstin_check_digit', 'uqc_unknown', 'state_code', 'doc_ranges', 'company_profile_incomplete'] as const;
export const FILE_MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, t(`gst.file.err.${c}`)]));

/** One line a problem: what is wrong, then the server's words naming it. With no issues, the refusal's own wording. */
export function problemLines(e: { code: string; message: string; issues: readonly { code: string; message: string }[] }): string[] {
  if (e.issues.length === 0) return [FILE_MESSAGES[e.code] ?? e.message];
  return e.issues.map((i) => {
    const what = FILE_MESSAGES[i.code];
    return what === undefined ? i.message : `${what}: ${i.message}`;
  });
}
