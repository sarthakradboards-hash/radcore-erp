// A report export's refusals and failures in words (RAD-169 on RAD-160's exports; ADR-009 §13).
import { downloadExport, type getExport } from '@radcore/lib-platform/contract';
import type { z } from 'zod';
import { ApiError } from '../../../../lib/api-client.ts';
import { t } from '../../../../lib/i18n/index.ts';

export const EXPORT_MESSAGES: Partial<Record<string, string>> = {
  export_in_progress: t('reports.export.err.export_in_progress'), not_ready: t('reports.export.err.not_ready'),
};

export function refusalText(e: unknown): string {
  if (!(e instanceof ApiError)) return t('reports.export.err.offline');
  return EXPORT_MESSAGES[e.code] ?? e.envelope.issues[0]?.message ?? e.envelope.message;
}

type Run = z.output<typeof getExport.output>;
/** Why a run that failed did, in words. */
export const failureText = (failure: Run['failure']) => t(`reports.export.failure.${failure ?? 'failed'}`);

/** Every code the download itself declares, for the test beside this file. */
export const DOWNLOAD_ERRORS = downloadExport.errors ?? [];
