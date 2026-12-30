'use client';
// An expense's lines as the bill prints them: what each is for, its taxable value and tax by head, and, once posted, the
// input credit claimed (or why none) and any tax that's ours to pay under reverse charge. The same table on the expense's
// page and on its cash approval, where the lines are the approval's own version.
import { formatMoney, formatNumber } from '@radcore/lib-common';
import { listExpenseCategories } from '@radcore/lib-accounts/contract';
import { Table } from '../../../../components/ui/table/table.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { creditWords, lineName, taxOf, type Line } from './expense-values.ts';

type Shown = Pick<Line, 'categoryId' | 'accountId' | 'taxable' | 'cgst' | 'sgst' | 'igst'> & Partial<Pick<Line, 'description' | 'credit' | 'reverseCharge'>>;

export function LinesTable({ caption, lines, posted = false }: { caption: string; lines: readonly Shown[]; posted?: boolean }) {
  const categories = useApiQuery(listExpenseCategories, {});
  const reverse = lines.some((l) => l.reverseCharge != null);
  const amounts = ['taxable', 'cgst', 'sgst', 'igst'] as const;
  return (
    <Table caption={caption} rows={lines.map((l, n) => ({ l, n }))} rowKey={({ n }) => String(n)} stack columns={[
      { header: t('books.expense.line.for'), cell: ({ l }) => (
        <>
          {categories.data === undefined ? t(categories.error === null ? 'loading' : 'books.expense.unnamed') : lineName(categories.data.items, l)}
          {l.description == null ? '' : ` (${l.description})`}
        </>
      ) },
      ...amounts.map((a) => ({ header: t(`books.expense.line.${a}`), numeric: true, cell: ({ l }: { l: Shown }) => formatNumber(l[a], 2) })),
      posted && { header: t('books.expense.line.credit'), cell: ({ l }) => creditWords(l.credit ?? null) },
      reverse && { header: t('books.expense.line.reverse'), numeric: true, cell: ({ l }) => (l.reverseCharge == null ? '' : formatMoney(taxOf(l.reverseCharge))) },
    ]} />
  );
}
