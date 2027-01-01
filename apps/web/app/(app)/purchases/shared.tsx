'use client';
// What the purchasing screens share (RAD-143): the refusals in the screen's words, where a PO is on its way, and its
// lines as a table. The server holds every rule (limits, approval, tax, what's been received); the screens draw what it
// sends and word what it refuses. No amount is worked out here (ADR-001, RC-176).
import { formatMoney, isMasked, type Masked, formatRate } from '@radcore/lib-common';
import type { getPurchaseOrder } from '@radcore/lib-purchasing/contract';
import type { z } from 'zod';
import type { ReactNode } from 'react';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { Pii } from '../../../components/ui/masked.tsx';
import { Table } from '../../../components/ui/table/table.tsx';
import { t } from '../../../lib/i18n/index.ts';
import { asWritten } from '../admin/decimal.ts';
import { onLine, textCell, withTexts } from '../sales/text-rows.tsx';

type Order = z.output<typeof getPurchaseOrder.output>;

const CODES = ['cost_read_needed', 'date_in_future', 'year_not_open', 'period_locked', 'month_filed', 'unknown_party', 'not_a_supplier', 'currency_needed', 'unknown_receipt', 'not_imported', 'receipt_in_shipment', 'receipt_twice', 'amount_not_positive', 'currency_not_taken', 'rate_too_large', 'overseas_services_only', 'rcm_bill_has_tax', 'unknown_item', 'item_inactive',
  'quantity_too_precise', 'wrong_status', 'company_profile_incomplete', 'version_changed', 'series_full',
  'over_approved', 'fixed_once_placed', 'po_received', 'own_request', 'approver_too_new', 'not_pending',
  'supplier_date_after_bill', 'gstin_mismatch', 'unknown_po_line', 'po_not_placed', 'other_supplier', 'unknown_receipt_line', 'receipt_not_posted', 'not_this_po_line', 'wrong_file_kind', 'not_ready', 'upload_refused', 'duplicate_bill', 'date_before_source', 'bill_file_required', 'goods_not_received', 'over_received', 'total_mismatch', 'nothing_to_revalue', 'account_inactive', 'charge_needs_category', 'not_in_category', 'category_inactive', 'still_applied', 'bill_returned',
  'unknown_location', 'location_inactive', 'not_a_rejects_place', 'qty_not_positive', 'unknown_batch', 'batches_mismatch', 'serials_mismatch', 'serial_twice', 'not_serialised', 'not_enough_stock', 'units_mismatch', 'unit_held', 'unit_batch', 'no_estimate', 'replacement_received', 'not_reversible', 'already_reversed'] as const;
/** The purchasing contracts' refusals in the screen's words, for Form's, ReasonDialog's and ConfirmDialog's `messages`. */
export const PURCHASE_MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, t(`purchases.err.${c}`)]));
/** A supplier return's: these codes' words above are about bills, so the server's own sentence shows instead (D-099). */
const BILL_WORDED = ['over_received', 'other_supplier', 'date_before_source', 'qty_not_positive', 'receipt_not_posted', 'wrong_status', 'series_full'];
export const RETURN_MESSAGES: Partial<Record<string, string>> = Object.fromEntries(Object.entries(PURCHASE_MESSAGES).filter(([c]) => !BILL_WORDED.includes(c)));

/** A finished step's button leaves with the status, taking the keyboard: the page's heading takes it (as the payment dialog does). */
export const toHeading = () => setTimeout(() => {
  const h = document.querySelector<HTMLElement>('#main h1');
  if (h === null) return;
  h.tabIndex = -1;
  h.focus();
}, 50);

/** Said while a failed refresh leaves a finished step's page as it was: the step stays away until a read works. */
export function Stale({ refetch }: { refetch: () => unknown }) {
  return (
    <p role="alert" className="admin-notice">
      {t('purchases.stale')} <button type="button" className="kit-button" onClick={() => void refetch()}>{t('error.retry')}</button>
    </p>
  );
}

/** A PO's number, or "Draft" while it has none. */
export const numberText = (number: string | null) => number ?? t('purchases.draft');
export const statusName = (s: Order['status']) => t(`purchases.status.${s}`);

/** The steps: draft, placed, closed; a cancelled PO's bar ends at Cancelled. */
export const orderSteps = (status: Order['status']) =>
  (status === 'cancelled' ? ['draft', 'placed', 'cancelled'] as const : ['draft', 'placed', 'closed'] as const)
    .map((key) => ({ key, label: statusName(key) }));

/** A purchase price, value or tax as the server sent it: blank for none, the mask (read as "Hidden") without cost:read
 * (RAD-232), else formatted by `how`. Never worked on: a mask isn't a number. */
export const showCost = (x: string | null | Masked, how: (v: string) => ReactNode = formatMoney): ReactNode =>
  (x === null ? '' : isMasked(x) ? <Pii value={x} /> : how(x));
const money = (x: string | null | Masked) => showCost(x);
/** A cost inside a sentence: formatted by `how`, or "Hidden" while it's masked. */
export const costWords = (x: string | Masked, how: (v: string) => string = formatMoney): string => (typeof x === 'string' ? how(x) : t('kit.masked'));
/** A cost's digits as plain words for a sentence, or nothing while it's masked. */
export const writtenCost = (x: string | null | Masked): string => (typeof x === 'string' ? asWritten(x) : '');
/** A purchase form's page: only for someone holding cost:read, who can see the prices they'd set (RAD-232); else what's missing. */
export function NeedsCost({ children }: { children: ReactNode }) {
  return useMe().permissions.includes('cost:read') ? children : <p role="alert" className="admin-notice">{t('purchases.costHidden')}</p>;
}
/** Several amounts of one line (its tax heads) joined, or their mask if any is masked. */
export const showCosts = (xs: readonly (string | null | Masked)[], how: (v: string) => string = formatMoney): ReactNode => {
  const masked = xs.find(isMasked);
  return masked === undefined ? xs.filter((x): x is string => x !== null && !isMasked(x)).map(how).join(' + ') : showCost(masked);
};

/** The lines: item, quantity, how much has come in, rate before GST, and the amounts the server worked out. While a draft's
 * tax can't be worked out the tax columns are empty; the PO's note says why. */
export function OrderLines({ number, lines, texts, currency = null }: {
  number: string | null; lines: Order['lines']; texts: Order['texts']; currency?: string | null;
}) {
  type L = Order['lines'][number];
  return (
    <Table caption={number === null ? t('purchases.lines') : t('purchases.lines.of', { number })} rows={withTexts(lines, texts)} rowKey={(e) => e.id} stack columns={[
      { header: t('purchases.line.item'), cell: (e) => (e.line === undefined ? textCell(e.text) : <>{e.line.name} ({e.line.sku})</>) },
      { header: t('purchases.line.qty'), numeric: true, cell: onLine<L>((l) => <>{asWritten(l.qty)} {l.unit}</>) },
      { header: t('purchases.line.received'), numeric: true, cell: onLine<L>((l) => asWritten(l.received)) },
      { header: t('purchases.line.rate'), numeric: true, cell: onLine<L>((l) => (currency === null || l.foreignRate === null ? showCost(l.rate, formatRate)
        : <>{showCost(l.rate, formatRate)} ({currency} {showCost(l.foreignRate, asWritten)})</>)) },
      { header: t('sales.amounts.taxable'), numeric: true, cell: onLine<L>((l) => money(l.amounts.taxable)) },
      { header: t('sales.amounts.cgst'), numeric: true, cell: onLine<L>((l) => money(l.amounts.cgst)) },
      { header: t('sales.amounts.sgst'), numeric: true, cell: onLine<L>((l) => money(l.amounts.sgst)) },
      { header: t('sales.amounts.igst'), numeric: true, quietZero: true, cell: onLine<L>((l) => money(l.amounts.igst)) },
      { header: t('sales.amounts.lineTotal'), numeric: true, cell: onLine<L>((l) => money(l.amounts.lineTotal)) },
    ]} />
  );
}

/** A read that failed is not "there are none": it says so, with a way to read it again. */
export function ReadFailed({ message, retry, focus = toHeading }: { message: string; retry: () => void; focus?: () => unknown }) {
  return (
    <>
      <p role="alert" className="kit-form-alert">{message}</p>
      <button type="button" className="kit-button" onClick={() => { retry(); focus(); }}>{t('kit.table.retry')}</button>
    </>
  );
}
