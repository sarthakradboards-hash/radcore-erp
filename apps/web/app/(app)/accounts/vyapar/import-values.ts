// A Vyapar import step's words (RAD-170 on RAD-162's #529; ADR-009 §14): what a run says as it goes, and each refusal.
import { z } from 'zod';
import { t } from '../../../../lib/i18n/index.ts';

/** The step's form: the uploaded file's id. Empty (none chosen, refused, or still uploading), nothing is sent. */
export const fileSchema = z.object({ fileId: z.string().min(1, t('books.vyapar.err.file')) });

/** not_pending is the upload confirm's own (sent already). opening_closed is RAD-162 PR 5's (backend-3), worded ahead of it. */
const CODES = ['not_pending', 'not_ready', 'upload_refused', 'wrong_file_kind', 'import_not_dry_run', 'import_step_order', 'import_committed',
  'opening_closed', 'cut_over_not_set', 'opening_pending', 'opening_posted', 'period_locked',
  'year_not_open'] as const;
export const IMPORT_MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, t(`books.vyapar.err.${c}`)]));

/** The server keeps no more problems than this (lib-platform's import engine). */
export const PROBLEMS_KEPT = 200;

export type Run = { status: 'queued' | 'checked' | 'refused' | 'committed'; commit: boolean; rows: number | null };

const counted = (key: 'books.vyapar.status.checked' | 'books.vyapar.status.committed' | 'books.vyapar.import', n: number) =>
  t(`${key}.${n === 1 ? 'one' : 'other'}`, { n: String(n) });
export const importLabel = (n: number) => counted('books.vyapar.import', n);

export function statusText({ status, commit, rows }: Run): string {
  if (status === 'queued' || status === 'refused') return t(`books.vyapar.status.${status}.${commit ? 'commit' : 'check'}`);
  if (status === 'checked' && (rows ?? 0) === 0) return t('books.vyapar.status.checked.empty');
  return counted(`books.vyapar.status.${status}`, rows ?? 0);
}

/** A dry run that found no problem and no row, which some steps let be imported. */
export const checkedEmpty = (run: Run): boolean => run.status === 'checked' && !run.commit && run.rows === 0;

/** Whether a once-only step was imported when the page first read it (`fetched` since mounting). The first answer is kept:
 * a later re-read, on coming back to the window, mustn't swap a finished run, and its focus, for "imported already". */
export const importedOnArrival = (kept: boolean | undefined, fetched: boolean, found: number): boolean | undefined =>
  kept ?? (fetched ? found > 0 : undefined);

/** The rows to offer for import: only after a dry run that found some and no problem. */
export const importable = (run: Run): number => (run.status === 'checked' && !run.commit ? (run.rows ?? 0) : 0);
