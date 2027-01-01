// The figures of what we owe, the whole side's on To pay (with the advances beside them) and one supplier's on its page (RAD-274).
import type { listToPay } from '@radcore/lib-accounts/contract';
import { formatMoney } from '@radcore/lib-common';
import type { z } from 'zod';
import { t } from '../../../../lib/i18n/index.ts';

export const owedCards = (o: Omit<z.output<typeof listToPay.output>['totals'], 'oldestDue' | 'advances'> & { advances?: string }) => [
  { label: t('books.toPay.col.owed'), value: formatMoney(o.outstanding) },
  { label: t('books.toPay.col.overdue'), value: formatMoney(o.overdue) },
  { label: t('books.toPay.col.week'), value: formatMoney(o.dueThisWeek) },
  { label: t('books.toPay.notOnBill'), value: formatMoney(o.notOnABill) },
  ...(o.advances === undefined ? [] : [{ label: t('books.toPay.advances'), value: formatMoney(o.advances) }]),
];
