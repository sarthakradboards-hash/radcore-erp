// A spare's history (D-034): every movement in and out, newest first, with what was on hand after it. A serialised item
// has none here: each of its units has its own trail.
import { formatDate, formatMoney, isMasked } from '@radcore/lib-common';
import { listStockMovements } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import type { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { Pii } from '../../../../../components/ui/masked.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';
import { PAGES, SALES } from '../../../stock/documents.ts';
import { asWritten } from '../../decimal.ts';

type Row = z.output<typeof listStockMovements.output>['items'][number];

const SOURCES: Partial<Record<string, MessageKey>> = Object.fromEntries(['goods_receipts', 'supplier_returns', 'deliveries', 'delivery_returns',
  'credit_notes', 'stock_transfers', 'stock_adjustments', 'stock_counts', 'job_work_challans', 'job_work_receipts', 'opening_balances']
  .map((s) => [s, `admin.items.history.source.${s}` as MessageKey]));

export function History({ itemId }: { itemId: string }) {
  const maySales = useMe().permissions.includes('sales:read');
  const list = useApiList(listStockMovements, { filter: { itemId } });
  const document = (r: Row) => {
    const name = [t(SOURCES[r.source.table] ?? 'admin.items.history.source.other'), r.number].filter(Boolean).join(' ');
    const page = PAGES[r.source.table];
    const words = r.reversal ? t('admin.items.history.cancelled', { document: name }) : name;
    return page === undefined || (SALES.has(r.source.table) && !maySales) ? words : <Link href={`${page}/${r.source.id}`}>{words}</Link>;
  };
  const columns: Column<Row>[] = [
    { id: 'date', header: t('admin.items.history.date'), cell: (r) => formatDate(r.businessDate) },
    { id: 'document', header: t('admin.items.history.document'), cell: document },
    { id: 'place', header: t('admin.items.history.place'), cell: (r) => r.locationName },
    { id: 'in', header: t('admin.items.history.in'), numeric: true, cell: (r) => (r.direction === 'in' ? asWritten(r.qty) : '') },
    { id: 'out', header: t('admin.items.history.out'), numeric: true, cell: (r) => (r.direction === 'out' ? asWritten(r.qty) : '') },
    { id: 'balance', header: t('admin.items.history.balance'), numeric: true, cell: (r) => asWritten(r.balance) },
    { id: 'batch', header: t('admin.items.history.batch'), cell: (r) => r.batches.map((b) => b.batchNo ?? t('admin.items.history.noBatch')).join(', ') },
    { id: 'value', header: t('admin.items.history.value'), numeric: true, cell: (r) => (isMasked(r.value) ? <Pii value={r.value} /> : formatMoney(r.value)) },
  ];
  return (
    <DataTable caption={t('admin.items.history.caption')} columns={columns} rowKey={(r) => r.id} list={list} empty={t('admin.items.history.none')} />
  );
}
