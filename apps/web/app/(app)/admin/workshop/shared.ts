// What the workshop setup screens share (RAD-190): the refusals in the screen's words, and small readers.
import { z } from 'zod';
import { t } from '../../../../lib/i18n/index.ts';

const CODES = ['name_taken', 'unknown_item', 'unknown_product_type', 'model_not_of_type', 'model_has_parts'] as const;
export const WORKSHOP_MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, t(`workshop.err.${c}`)]));

export const inUse = (active: boolean) => t(active ? 'workshop.inUse.yes' : 'workshop.inUse.no');
export const months = (n: number) => t('workshop.months', { n: String(n) });
/** Warranty months as typed: a whole number 0 to 120. */
export const monthsField = z.string().trim().regex(/^(120|1[01]\d|\d{1,2})$/, t('workshop.models.warranty.bad')).transform(Number);

/** A list the page reads whole, as the table reads a list: no next page. */
export function wholeList<D, T>(q: { data: D | undefined; isPending: boolean; error: Error | null; refetch: () => unknown }, pick: (d: D) => readonly T[]) {
  return {
    items: q.data === undefined ? [] : pick(q.data), hasNextPage: false, fetchNextPage: () => undefined, isFetchingNextPage: false,
    isPending: q.isPending, error: q.error, refetch: () => void q.refetch(),
  };
}
