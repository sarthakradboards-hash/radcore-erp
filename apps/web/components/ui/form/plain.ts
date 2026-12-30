// The words for a check that brings none of its own, so the library's ("Too small: expected string to have >=1 characters")
// never reaches the person. A schema's own message, on the schema or in a refine, still wins (RAD-277).
import type { z } from 'zod';
import { t } from '../../../lib/i18n/index.ts';

export const plain: z.core.$ZodErrorMap = (issue) => {
  if (issue.code === 'too_small') {
    const min = String(issue.minimum);
    if (issue.origin === 'array' || issue.origin === 'set') return t('kit.form.err.choose');
    if (issue.origin !== 'string') return t('kit.form.err.low', { n: min });
    return min === '1' ? t('kit.form.err.empty') : t('kit.form.err.short', { n: min });
  }
  if (issue.code === 'too_big') return t(issue.origin === 'string' ? 'kit.form.err.long' : 'kit.form.err.high', { n: String(issue.maximum) });
  return issue.input === '' || issue.input === undefined ? t('kit.form.err.empty') : t('kit.form.err.check');
};
