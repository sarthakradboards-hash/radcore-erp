// The daily compare's words (RAD-170 on RAD-167's #766; ADR-009 §14): the six files, each figure and each refusal.
import { compareDayContract, DOCUMENT_ISSUES, FIGURES, giveReasonsContract, RECONCILIATION_FILES, signWeekContract,
  type DAY_STATUSES } from '@radcore/lib-accounts/contract';
import { addDays, asQuantity, formatMoment, formatMoney, formatNumber, indiaDate, type Masked } from '@radcore/lib-common';
import { z } from 'zod';
import { t } from '../../../../../lib/i18n/index.ts';

export type FileKind = (typeof RECONCILIATION_FILES)[number];

/** Each export's headings, as lib-accounts' row schemas name them: the file's own words, so not translated. */
export const COLUMNS: Readonly<Record<FileKind, string>> = {
  sales: 'Type, Date, Number, Party, Taxable, CGST, SGST, IGST, Cess, Round Off',
  purchases: 'Type, Date, Number, Party, Taxable, CGST, SGST, IGST, Cess',
  daybook: 'Type, Date, Number, Party, Account, Amount',
  parties: 'Party, Receivable, Payable',
  balances: 'Account, Balance',
  stock: 'Item, Quantity, Value',
};

export const fileName = (k: FileKind) => t(`books.compare.file.${k}`);

/** The form: the day and the six uploaded files' ids, each empty until its upload is done. */
export const formSchema = z.object({
  // Said on the Day box: the server's own refusal names no field.
  date: z.string().min(1, t('books.compare.err.date')).refine((d) => d <= indiaDate(new Date()), t('books.compare.err.date_in_future')),
  files: z.object(Object.fromEntries(RECONCILIATION_FILES.map((k) => [k, z.string().min(1, t('books.vyapar.err.file'))])) as
    Record<FileKind, z.ZodString>),
});

// upload_refused and not_ready name their file, so the server's words show under it; these are for the form as a whole.
const words = (codes: readonly string[] | undefined, at: (c: string) => string): Partial<Record<string, string>> =>
  Object.fromEntries((codes ?? []).map((c) => [c, at(c)]));
export const MESSAGES = words(compareDayContract.errors, (c) => t(`books.compare.err.${c as 'not_ready'}`));
export const REASON_MESSAGES = words(giveReasonsContract.errors, (c) => t(`books.compare.give.err.${c as 'rows_changed'}`));
// reasons_missing and days_not_reconciled keep the server's words, which count or name what's owed.
export const MARK_MESSAGES = words(['wrong_status', 'cost_read_needed'], (c) => t(`books.compare.mark.err.${c as 'wrong_status'}`));
export const SIGN_MESSAGES = words(signWeekContract.errors?.filter((c) => c !== 'days_not_reconciled'),
  (c) => t(`books.compare.sign.err.${c as 'week_not_over'}`));

/** The server's limit on one reason's rows, and its reason's length. */
export const ROWS_MAX = 200;
export const reasonSchema = z.object({ reason: z.string().trim().min(1, t('books.compare.give.why')).max(500, t('books.compare.give.long')) });

const weekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
export const weekSchema = z.object({ weekStart: z.string().min(1, t('books.compare.sign.monday')).refine((d) => d === '' || weekday(d) === 1, t('books.compare.sign.monday')) });
/** The Monday of the last week that's over. */
export const lastWeek = (today: string) => addDays(today, -((weekday(today) + 6) % 7) - 7);

/** "Asha, 28-12-2026, 6:30 pm", or nothing until it's done. */
export const signedBy = (who: { displayName: string | null } | null, at: string | null) =>
  who === null || at === null ? '' : `${who.displayName ?? t('books.compare.someone')}, ${formatMoment(at)}`;


export const statusText = (s: (typeof DAY_STATUSES)[number]) => t(`books.compare.status.${s}`);
export const issueText = (i: (typeof DOCUMENT_ISSUES)[number] | null) => (i === null ? '' : t(`books.compare.issue.${i}`));

type Figure = (typeof FIGURES)[number];
/** "Sales: CGST", "Receipts", "One sales document". */
export function figureText(f: Figure): string {
  const [group = '', part] = f.split('.');
  if (group === 'document') return t('books.compare.figure.document', { group: t(`books.compare.group.${part as 'sales'}`) });
  const name = t(`books.compare.group.${group as 'sales'}`);
  return part === undefined ? name : t('books.compare.figure.of', { group: name, part: t(`books.compare.part.${part as 'cgst'}`) });
}

/** Money, with the third decimal when it holds something: a gap of 0.004 needs a reason, so it can't read as 0.00. */
const money = (v: string) => (/\.\d\d[1-9]/.test(v) ? `${v.startsWith('-') ? '-' : ''}₹${formatNumber(v.replace('-', ''), 3)}` : formatMoney(v));

/** Quantities and counts as written; everything else is money. */
export const amountText = (f: Figure, v: string | Masked) =>
  typeof v !== 'string' ? v : f === 'sales.count' || f === 'sales.cancelled' || f === 'stock.qty' ? asQuantity(v) : money(v);
