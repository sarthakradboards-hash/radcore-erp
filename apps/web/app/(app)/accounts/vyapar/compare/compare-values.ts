// The daily compare's words (RAD-170 on RAD-167's #766; ADR-009 §14): the six files, each figure and each refusal.
import { compareDayContract, DOCUMENT_ISSUES, FIGURES, RECONCILIATION_FILES, type DAY_STATUSES } from '@radcore/lib-accounts/contract';
import { asWritten, formatMoney, type Masked } from '@radcore/lib-common';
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
  date: z.string().min(1, t('books.compare.err.date')),
  files: z.object(Object.fromEntries(RECONCILIATION_FILES.map((k) => [k, z.string().min(1, t('books.vyapar.err.file'))])) as
    Record<FileKind, z.ZodString>),
});

export const MESSAGES: Partial<Record<string, string>> = Object.fromEntries((compareDayContract.errors ?? [])
  .map((c) => [c, t(`books.compare.err.${c}`)]));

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

/** Quantities and counts as written; everything else is money. */
export const amountText = (f: Figure, v: string | Masked) =>
  typeof v !== 'string' ? v : f === 'sales.count' || f === 'sales.cancelled' || f === 'stock.qty' ? asWritten(v) : formatMoney(v);
