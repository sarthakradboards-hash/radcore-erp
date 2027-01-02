'use client';
// What the purchase bill screens share (RAD-143 on RAD-138's contracts): status names, the status bar's steps, and the match view.
// The match view is three-way: each goods line's PO and receipt, its rate against the PO's, and whether that's past
// purchasing.bill_tolerance_pct, all as the server reports them (overPoRate, overTolerance). Nothing is worked out here.
// A reverse-charge charge (RAD-169 on RAD-153, ADR-010 §4) shows the GST we pay ourselves, by head, as the server reports it.
import { dec, isMasked, type Masked, formatRate } from '@radcore/lib-common';
import { FREE_ITEM, type getPurchaseBill } from '@radcore/lib-purchasing/contract';
import type { z } from 'zod';
import { Table } from '../../../../components/ui/table/table.tsx';
import { t } from '../../../../lib/i18n/index.ts';
import { asQuantity, asWritten } from '../../admin/decimal.ts';
import { showCost, showCosts } from '../shared.tsx';
import { textCell } from '../../sales/text-rows.tsx';

export type Bill = z.output<typeof getPurchaseBill.output>;
type Status = Bill['status'];

export const billStatusName = (s: Status) => t(`purchases.bill.status.${s}`);
/** Our number once posted, "Draft" before. */
export const billNumberText = (number: string | null) => number ?? t('purchases.bill.status.draft');
/** Draft, then posted; a cancelled bill's bar runs on to Cancelled. */
export const billSteps = (s: Status) => (s === 'cancelled' ? ['draft', 'posted', 'cancelled'] as const : ['draft', 'posted'] as const)
  .map((key) => ({ key, label: billStatusName(key) }));

const money = (x: string | Masked | null) => showCost(x);
const tax = (a: Bill['lines'][number]['amounts']) => showCosts([a.cgst, a.sgst, a.igst]);
const percent = (x: string | Masked | null) => showCost(x, (v) => `${asWritten(v)}%`);
/** The reverse-charge heads that carry tax (IGST, or CGST + SGST), or nothing on a line that isn't under reverse charge. */
export const rcmTax = ({ reverseCharge: r }: Bill['lines'][number]['amounts']) => {
  if (r === null) return '';
  const heads = [r.cgst, r.sgst, r.igst].filter((x) => isMasked(x) || !dec(x).isZero());
  return showCosts(heads.length === 0 ? [r.igst] : heads);
};

/** A bill line's name, to tell which line a text follows. */
const lineName = (l: Bill['lines'][number] | undefined) => (l === undefined ? '' : l.kind === 'charge' ? l.description : l.name);

/** The match view: each goods line against its PO line and receipt line, then the charges. */
export function MatchView({ bill }: { bill: Bill }) {
  const goods = bill.lines.filter((l) => l.kind === 'goods');
  const charges = bill.lines.filter((l) => l.kind === 'charge');
  const jobWork = bill.lines.filter((l) => l.kind === 'job_work');
  const rcm = charges.some((l) => l.amounts.reverseCharge !== null);
  return (
    <>
      {goods.length === 0 ? null : <Table caption={t('purchases.bill.match')} rows={goods} rowKey={(l) => l.id} stack columns={[
        { header: t('purchases.bill.col.item'), cell: (l) => <>{l.name} ({l.sku})</> },
        { header: t('purchases.bill.col.po'), cell: (l) => l.poNumber },
        { header: t('purchases.bill.col.received'), cell: (l) => l.receiptLineId === null ? t('purchases.bill.notReceived') : t('purchases.bill.received') },
        { header: t('purchases.bill.col.qty'), numeric: true, cell: (l) => <>{asQuantity(l.qty)} {l.unit}</> },
        { header: t('purchases.bill.col.poRate'), numeric: true, cell: (l) => showCost(l.poRate, formatRate) },
        { header: t('purchases.bill.col.rate'), numeric: true, cell: (l) => showCost(l.rate, formatRate) },
        { header: t('purchases.bill.col.over'), numeric: true, cell: (l) => l.overPoRate === FREE_ITEM ? t('purchases.bill.freeItem') : percent(l.overPoRate) },
        { header: t('purchases.bill.col.verdict'), cell: (l) => l.overTolerance ? <strong>{t('purchases.bill.pastTolerance')}</strong> : t('purchases.bill.withinTolerance') },
        { header: t('sales.amounts.taxable'), numeric: true, cell: (l) => money(l.amounts.taxable) },
        { header: t('purchases.bill.col.gst'), numeric: true, cell: (l) => tax(l.amounts) },
        { header: t('purchases.bill.col.lineTotal'), numeric: true, cell: (l) => money(l.amounts.lineTotal) },
      ]} />}
      {charges.length === 0 ? null : (
        <Table caption={t(goods.length === 0 && jobWork.length === 0 ? 'purchases.bill.charges.only' : 'purchases.bill.charges')} rows={charges} rowKey={(l) => l.id} stack columns={[
          { header: t('purchases.bill.col.charge'), cell: (l) => <>{t(`purchases.bill.charge.${l.charge}`)}: {l.description}</> },
          { header: t('purchases.bill.col.hsn'), cell: (l) => l.hsn },
          { header: t('sales.amounts.taxable'), numeric: true, cell: (l) => money(l.amounts.taxable) },
          { header: t('purchases.bill.col.gst'), numeric: true, cell: (l) => tax(l.amounts) },
          rcm && { header: t('purchases.bill.col.rcm'), numeric: true, cell: (l) => rcmTax(l.amounts) },
          { header: t('purchases.bill.col.lineTotal'), numeric: true, cell: (l) => money(l.amounts.lineTotal) },
        ]} />
      )}
      {rcm ? <p className="admin-notice">{t('purchases.bill.rcm.note')}</p> : null}
      {jobWork.length === 0 ? null : (
        // A job worker's charges (#408), against the charge rate their job-work receipt recorded. Its four reference fields are
        // null for a reader who can't see that receipt, so they show nothing then.
        <Table caption={t('purchases.bill.jobWork')} rows={jobWork} rowKey={(l) => l.id} stack columns={[
          { header: t('purchases.bill.jobWork.made'), cell: (l) => <>{l.name} ({l.sku})</> },
          { header: t('purchases.bill.jobWork.receipt'), cell: (l) => l.receiptNumber ?? '' },
          { header: t('purchases.bill.col.qty'), numeric: true, cell: (l) => <>{asQuantity(l.qty)} {l.unit}</> },
          { header: t('purchases.bill.jobWork.chargeRate'), numeric: true, cell: (l) => l.chargeRate === null ? '' : formatRate(l.chargeRate) },
          { header: t('purchases.bill.col.rate'), numeric: true, cell: (l) => showCost(l.rate, formatRate) },
          { header: t('purchases.bill.jobWork.over'), numeric: true, cell: (l) => l.overChargeRate === FREE_ITEM ? t('purchases.bill.freeItem') : percent(l.overChargeRate) },
          { header: t('purchases.bill.col.verdict'), cell: (l) => l.overTolerance === null ? '' : l.overTolerance ? <strong>{t('purchases.bill.pastTolerance')}</strong> : t('purchases.bill.withinTolerance') },
          { header: t('purchases.bill.col.hsn'), cell: (l) => l.hsn },
          { header: t('sales.amounts.taxable'), numeric: true, cell: (l) => money(l.amounts.taxable) },
          { header: t('purchases.bill.col.gst'), numeric: true, cell: (l) => tax(l.amounts) },
          { header: t('purchases.bill.col.lineTotal'), numeric: true, cell: (l) => money(l.amounts.lineTotal) },
        ]} />
      )}
      {bill.texts.length === 0 ? null : (
        // The bill's lines show in three tables by kind, so a text is told by the line it follows (RAD-228).
        <Table caption={t('purchases.bill.texts')} rows={bill.texts.map((x, k) => ({ id: String(k), ...x }))} rowKey={(x) => x.id} stack columns={[
          { header: t('purchases.bill.texts.after'), cell: (x) => (x.afterLine === 0 ? t('purchases.bill.texts.first') : t('purchases.bill.texts.line', { n: String(x.afterLine), name: lineName(bill.lines[x.afterLine - 1]) })) },
          { header: t('purchases.bill.texts.text'), cell: (x) => textCell(x) },
        ]} />
      )}
      {bill.chargesOverTolerance ? <p className="admin-notice">{t('purchases.bill.chargesPast')}</p> : null}
    </>
  );
}
