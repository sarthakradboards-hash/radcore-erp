'use client';
// The lines of what is being approved (RAD-277). Each kind reads the document through its own route, so what shows here is
// exactly what this person may see on the document: its scope and its cost masking are the server's.
import { formatMoney } from '@radcore/lib-common';
import { getPurchaseBill, getPurchaseOrder } from '@radcore/lib-purchasing/contract';
import { getCreditNote, getDelivery, getInvoice, getOrder } from '@radcore/lib-sales/contract';
import { getStockAdjustment, getStockCount, getStockTransfer } from '@radcore/lib-stock/contract';
import type { ReactNode } from 'react';
import { Table } from '../../../components/ui/table/table.tsx';
import { useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';
import { asPrice, asWritten } from '../admin/decimal.ts';
import { showCost } from '../purchases/shared.tsx';
import { Value } from '../stock/shared.tsx';

type Column<T> = { header: string; numeric?: boolean; cell: (line: T) => ReactNode };

/** The read's lines as a table that stacks into cards on a phone. A document this person can't read says so. */
function Lines<T>({ error, rows, columns }: { error: unknown; rows: readonly T[] | undefined; columns: readonly Column<T>[] }) {
  if (error !== null) return <p>{t('approvals.lines.cannotRead')}</p>;
  if (rows === undefined) return <p>{t('loading')}</p>;
  // A line's place in its document is its key: nothing is ticked, moved or typed in here.
  return <Table stack caption={t('approvals.lines')} rows={rows} rowKey={(l) => String(rows.indexOf(l))} columns={columns} />;
}

type Named = { name: string; sku?: string };
const item = <T extends Named>(): Column<T> => ({ header: t('sales.line.item'), cell: (l) => <>{l.name}{l.sku === undefined ? '' : ` (${l.sku})`}</> });
const qty = <T extends { qty: string | null }>(): Column<T> => ({ header: t('sales.line.qty'), numeric: true, cell: (l) => (l.qty === null ? '' : asWritten(l.qty)) });

/** Why a line waits and the list price it was set against, by its place in the document. */
type LineNotes = ReadonlyMap<number, readonly string[]>;
type Priced = Named & { lineNo: number; qty: string; rate: string; discountPercent: string };
const priced = (notes: LineNotes): Column<Priced>[] => [
  item(), qty(),
  { header: t('sales.line.rate'), numeric: true, cell: (l) => asPrice(l.rate) },
  { header: t('sales.line.discount'), numeric: true, cell: (l) => asWritten(l.discountPercent) },
  ...(notes.size === 0 ? [] : [{ header: t('approvals.lines.why'), cell: (l: Priced) => (notes.get(l.lineNo - 1) ?? []).map((n) => <div key={n}>{n}</div>) }]),
];

export function OrderLines({ id, notes }: { id: string; notes: LineNotes }) {
  const q = useApiQuery(getOrder, { id });
  return <Lines error={q.error} rows={q.data?.lines} columns={priced(notes)} />;
}
export function InvoiceLines({ id, notes }: { id: string; notes: LineNotes }) {
  const q = useApiQuery(getInvoice, { id });
  return <Lines error={q.error} rows={q.data?.lines} columns={priced(notes)} />;
}
export function DeliveryLines({ id }: { id: string }) {
  const q = useApiQuery(getDelivery, { id });
  return <Lines error={q.error} rows={q.data?.lines} columns={[item(), qty()]} />;
}
export function CreditLines({ id }: { id: string }) {
  const q = useApiQuery(getCreditNote, { id });
  return <Lines error={q.error} rows={q.data?.lines}
    columns={[item(), qty(), { header: t('sales.invoice.lineTotal'), numeric: true, cell: (l) => (l.lineTotal === null ? '' : formatMoney(l.lineTotal)) }]} />;
}

export function PurchaseOrderLines({ id }: { id: string }) {
  const q = useApiQuery(getPurchaseOrder, { id });
  return <Lines error={q.error} rows={q.data?.lines} columns={[
    item(), qty(), { header: t('purchases.line.rate'), numeric: true, cell: (l) => showCost(l.rate, asPrice) },
    { header: t('sales.invoice.lineTotal'), numeric: true, cell: (l) => showCost(l.amounts.lineTotal) },
  ]} />;
}
export function BillLines({ id }: { id: string }) {
  const q = useApiQuery(getPurchaseBill, { id });
  return <Lines error={q.error} rows={q.data?.lines} columns={[
    { header: t('sales.line.item'), cell: (l) => (l.kind === 'charge' ? l.description : `${l.name} (${l.sku})`) },
    { header: t('sales.line.qty'), numeric: true, cell: (l) => (l.kind === 'charge' ? '' : asWritten(l.qty)) },
    { header: t('purchases.line.rate'), numeric: true, cell: (l) => (l.kind === 'charge' ? '' : showCost(l.rate, asPrice)) },
    { header: t('sales.invoice.lineTotal'), numeric: true, cell: (l) => showCost(l.amounts.lineTotal) },
  ]} />;
}

export function CountLines({ id }: { id: string }) {
  const q = useApiQuery(getStockCount, { id });
  return <Lines error={q.error} rows={q.data?.lines} columns={[
    item(), { header: t('stock.count.found'), numeric: true, cell: (l) => asWritten(l.found) },
    { header: t('stock.count.book'), numeric: true, cell: (l) => asWritten(l.book) },
    { header: t('stock.count.difference'), numeric: true, cell: (l) => asWritten(l.difference) },
    { header: t('stock.line.value'), numeric: true, cell: (l) => <Value x={l.value} /> },
  ]} />;
}
export function AdjustmentLines({ id }: { id: string }) {
  const q = useApiQuery(getStockAdjustment, { id });
  return <Lines error={q.error} rows={q.data?.lines} columns={[
    item(), { header: t('stock.adjustment.direction'), cell: (l) => t(l.direction === 'in' ? 'stock.adjustment.direction.in' : 'stock.adjustment.direction.out') },
    { header: t('stock.adjustment.qty'), numeric: true, cell: (l) => asWritten(l.qty) },
    { header: t('stock.line.value'), numeric: true, cell: (l) => <Value x={l.value} /> },
  ]} />;
}
export function TransferLines({ id }: { id: string }) {
  const q = useApiQuery(getStockTransfer, { id });
  return <Lines error={q.error} rows={q.data?.lines} columns={[
    item(), qty(), { header: t('stock.line.value'), numeric: true, cell: (l) => <Value x={l.value} /> },
  ]} />;
}
