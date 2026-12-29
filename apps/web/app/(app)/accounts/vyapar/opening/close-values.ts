// Closing the opening import's refusals (RAD-170 on RAD-162's close; ADR-009 §14).
import { t } from '../../../../../lib/i18n/index.ts';

export const CLOSE_MESSAGES: Partial<Record<string, string>> = {
  opening_closed: t('books.vyapar.close.already'),
  opening_pending: t('books.vyapar.close.waiting'),
  opening_incomplete: t('books.vyapar.close.incomplete'),
  cut_over_not_set: t('books.vyapar.err.cut_over_not_set'),
  lock_in_future: t('books.vyapar.close.early'),
};
