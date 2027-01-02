'use client';
// What the sales screens share (RAD-125): the row types read off lib-sales' contracts, the refusals in the screen's
// words, and a document's lines as a table. The server holds every rule (credit, price, status, dates); the screens only
// draw what it sends and word what it refuses.
import { formatMoney, isMasked, type Masked, formatRate } from '@radcore/lib-common';
import type { getQuote, listOrders, listQuotes } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { Fragment, useState, type ReactNode } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { textCell } from './text-rows.tsx';
import { t } from '../../../lib/i18n/index.ts';
import { Pii } from '../../../components/ui/masked.tsx';
import { Table } from '../../../components/ui/table/table.tsx';
import { asQuantity, asWritten } from '../admin/decimal.ts';
import '../../../components/ui/record/record.css';
import { orderProgress } from './status.ts';

type Quote = z.output<typeof getQuote.output>;
export type QuoteRow = z.output<typeof listQuotes.output>['items'][number];
export type OrderRow = z.output<typeof listOrders.output>['items'][number];
type Line = Quote['lines'][number];

// needs_override has no line here: its message and the issues the server names read best as it sends them.
const CODES = ['date_in_future', 'date_before_source', 'unknown_party', 'not_a_customer', 'unknown_item', 'quantity_too_precise',
  'wrong_status', 'year_not_open', 'period_locked', 'month_filed', 'order_delivered', 'reason_required', 'version_changed',
  'not_on_source', 'over_quantity', 'other_party', 'account_inactive', 'company_profile_incomplete',
  'still_applied', 'credit_note_stands', 'change_over_checks', 'unknown_location', 'location_inactive',
  'place_not_sellable', 'not_enough_stock', 'qty_not_positive', 'batches_mismatch', 'units_mismatch', 'serial_twice', 'not_serialised',
  'delivery_in_use', 'fitted_parts', 'already_reversed', 'not_reversible', 'unit_held', 'mixed_condition', 'unit_damaged', 'booking_live',
  'exceeds_invoice', 'exceeds_credit', 'invoice_cancelled', 'credit_not_posted', 'refund_other_party', 'wrong_credit', 'unknown_account',
  'not_money_account', 'ship_to_differs'] as const;
/** The sales contracts' refusals in the screen's words, for Form's and ReasonDialog's `messages`. */
export const SALES_MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, t(`sales.err.${c}`)]));

/** A document's number, or "Draft" while it has none. */
export const numberText = (number: string | null) => number ?? t('sales.draft');

/** A line as the table reads it: its amounts, and for an order's line how much has been delivered and invoiced. */
type TableLine = Line & { delivered?: string; invoiced?: string };
type Row = { id: string; line?: TableLine; text?: Quote['texts'][number] };
// An amount, or its mask where a purchase's are costs without cost:read (RAD-232).
const money = (x: string | Masked | null): ReactNode => (x === null ? '' : isMasked(x) ? <Pii value={x} /> : formatMoney(x));

/** The lines: item, quantity (and for an order, delivered and invoiced), rate before GST, discount, and the amounts. While a
 * draft's tax can't be worked out the tax columns are empty; the document's note says why. */
export function LinesTable({ number, lines, texts = [], status }: { number: string | null; lines: readonly TableLine[];
  texts?: Quote['texts']; status?: string }) {
  const progress = lines.some((l) => l.delivered !== undefined);
  // What is still to do, when the document is an order.
  const left = progress ? orderProgress(status ?? '', lines.map((l) => ({ qty: l.qty, delivered: l.delivered ?? '0', invoiced: l.invoiced ?? '0' }))).lines : [];
  const leftOf = (l: TableLine, k: 'toDeliver' | 'toInvoice') => asQuantity(left[lines.indexOf(l)]?.[k] ?? '0');
  // A section or a note sits among the lines after the item line it follows, in the item column and nowhere else (RAD-228).
  const at = (n: number): Row[] => texts.flatMap((x, i) => (x.afterLine === n ? [{ text: x, id: `text-${i}` }] : []));
  const rows: Row[] = [...at(0), ...lines.flatMap((l, i): Row[] => [{ line: l, id: l.id }, ...at(i + 1)])];
  const item = (r: Row) => r.line;
  const num = (f: (l: TableLine) => ReactNode) => (r: Row): ReactNode => (r.line === undefined ? '' : f(r.line));
  return (
    <Table caption={number === null ? t('sales.lines') : t('sales.lines.of', { number })} rows={rows} rowKey={(r) => r.id} stack columns={[
      { header: t('sales.line.item'), cell: (r) => (r.text === undefined ? `${item(r)?.name ?? ''} (${item(r)?.sku ?? ''})` : textCell(r.text)) },
      { header: t('sales.line.qty'), numeric: true, cell: num((l) => asQuantity(l.qty)) },
      progress && { header: t('sales.line.delivered'), numeric: true, quietZero: true, cell: num((l) => (l.delivered === undefined ? '' : asQuantity(l.delivered))) },
      progress && { header: t('sales.line.invoiced'), numeric: true, quietZero: true, cell: num((l) => (l.invoiced === undefined ? '' : asQuantity(l.invoiced))) },
      progress && { header: t('sales.line.toDeliver'), numeric: true, quietZero: true, cell: num((l) => leftOf(l, 'toDeliver')) },
      progress && { header: t('sales.line.toInvoice'), numeric: true, quietZero: true, cell: num((l) => leftOf(l, 'toInvoice')) },
      { header: t('sales.line.rate'), numeric: true, cell: num((l) => formatRate(l.rate)) },
      { header: t('sales.line.discount'), numeric: true, cell: num((l) => asWritten(l.discountPercent)) },
      ...(['taxable', 'cgst', 'sgst', 'igst', 'lineTotal'] as const).map((k) => ({ header: t(`sales.amounts.${k}`), numeric: true, quietZero: k === 'igst', cell: num((l) => money(l.amounts[k])) })),
    ]} />
  );
}

type Amount = string | Masked;
type Amounts = { placeOfSupply?: string | null; taxable: Amount; cgst: Amount | null; sgst: Amount | null; igst: Amount | null; roundOff: Amount | null; total: Amount | null; note: string | null };

/** Why a draft's tax can't be worked out; a missing rate also says who can put it right. */
export function AmountsNote({ text }: { text: string }) {
  const mayAddRates = useMe().permissions.includes('gst:write');
  // The server words the note; a missing rate is the one it can send that has a screen to go to.
  const rate = text.includes('No GST rate covers');
  return (
    <p className="admin-notice">
      {text}
      {!rate ? null : mayAddRates ? <> <Link href="/admin/gst-rates">{t('sales.amounts.openRates')}</Link></> : ` ${t('sales.amounts.askAdmin')}`}
    </p>
  );
}

/** A draft whose tax can't be worked out can't be sent, placed or posted: the first press says why, and opens nothing
 * (the button is never greyed). `stop` answers whether it did. */
export function useNoteStop(note: string | null) {
  const [pressed, setPressed] = useState(false);
  return {
    stop: () => { if (note !== null) setPressed(true); return note !== null; },
    alert: pressed && note !== null ? <div role="alert"><AmountsNote text={note} /></div> : null,
  };
}

/** The document's totals as the server worked them out (a draft's on read, a sent quote's or confirmed order's as stored), and
 * its note when the tax can't be worked out yet. The screen adds nothing up and holds no GST rule. */
export function AmountsSummary({ number, amounts }: { number: string | null; amounts: Amounts }) {
  const rows: [string, ReactNode | null][] = [
    [t('sales.amounts.taxable'), money(amounts.taxable)], [t('sales.amounts.cgst'), amounts.cgst === null ? null : money(amounts.cgst)],
    [t('sales.amounts.sgst'), amounts.sgst === null ? null : money(amounts.sgst)], [t('sales.amounts.igst'), amounts.igst === null ? null : money(amounts.igst)],
    [t('sales.amounts.roundOff'), amounts.roundOff === null ? null : money(amounts.roundOff)],
    [t('sales.amounts.total'), amounts.total === null ? null : money(amounts.total)],
  ];
  return (
    <>
      {amounts.note === null ? null : <AmountsNote text={amounts.note} />}
      <dl className="admin-facts record-totals" aria-label={t('sales.amounts.of', { number: numberText(number) })}>
        {rows.filter(([, v]) => v !== null).map(([label, value]) => {
          const grand = label === t('sales.amounts.total') ? 'record-grand' : undefined;
          return <Fragment key={label}><dt className={grand}>{label}</dt><dd className={grand}>{value}</dd></Fragment>;
        })}
      </dl>
    </>
  );
}
