// What a read that failed says (RAD-277): a refusal, a connection that dropped, or a server that could not answer. Only
// the last two are worth trying again.
import { ApiError } from '../api-client.ts';
import { t } from '../i18n/index.ts';

export function readFailure(error: unknown): { words: string; refused: boolean; unreached: boolean } {
  if (!(error instanceof ApiError)) return { words: t('error.offline'), refused: false, unreached: true };
  if (error.code === 'forbidden') return { words: t('error.refused'), refused: true, unreached: false };
  return { words: error.status >= 500 ? t('error.server') : error.message, refused: false, unreached: false };
}
