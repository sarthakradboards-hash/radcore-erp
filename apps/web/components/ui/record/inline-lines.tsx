'use client';
// Lines edited in place (RAD-221, table in RAD-277): one heading row, a row a line, the total underneath. A line stays a
// named group and each box keeps its own label, which only a phone shows.
// Amounts are decimal strings added with lib-common, never floats; the server works out the ones that count.
import { dec, formatMoney, roundMoney, sum } from '@radcore/lib-common';
import type { ReactNode } from 'react';
import { t } from '../../../lib/i18n/index.ts';
import './record.css';

const NUMBER = /^\d+(\.\d+)?$/;

type Line = { qty: string; rate: string; discountPercent?: string };

/** One line's amount before tax: quantity × rate less the discount, rounded per line as the server saves it; null while a box
 * isn't a number yet. */
export function lineAmount({ qty, rate, discountPercent = '0' }: Line) {
  const parts = [qty.trim(), rate.trim(), discountPercent.trim()] as const;
  if (!parts.every((p) => NUMBER.test(p))) return null;
  return roundMoney(dec(parts[0]).times(dec(parts[1])).times(dec('100').minus(dec(parts[2]))).div('100'));
}

/** The lines' amounts before tax added up, leaving out a line that isn't all typed yet. */
export function untaxed(lines: readonly Line[]) {
  return sum(lines.flatMap((l) => lineAmount(l) ?? [])).toFixed(2);
}

/** A line's amount, read-only: the card's last row on a phone, its own column on a wide screen. */
export function LineAmount({ line }: { line: Line | undefined }) {
  const amount = line === undefined ? null : lineAmount(line);
  return (
    <div className="record-amount">
      <span aria-hidden="true">{t('kit.record.amount')}</span>
      <span><span className="visually-hidden">{t('kit.record.amountBeforeGst')} </span>{amount === null ? '' : formatMoney(amount)}</span>
    </div>
  );
}

/** The two buttons that put a heading or free text among the lines (RAD-228): they carry no item, quantity or amount. */
export function AddTextButtons({ onSection, onNote }: { onSection: () => void; onNote: () => void }) {
  return (
    <>
      <button type="button" className="kit-button" data-add onClick={onSection}>{t('kit.record.addSection')}</button>
      <button type="button" className="kit-button" onClick={onNote}>{t('kit.record.addNote')}</button>
    </>
  );
}

/** A line's remove button: a cross in the last column, named in full. */
export function RemoveLine({ label, onClick }: { label: string; onClick: () => void }) {
  return <button type="button" className="kit-button record-x" aria-label={label} onClick={onClick}><span aria-hidden="true">×</span></button>;
}

/** `lines` are the item lines only. `heads` name the typed columns, the item's first; the amount column follows them.
 * `actions` are the add buttons, laid in a row that wraps at 320 px, and `note` is the hint under them. An item line is a
 * `record-line` with `data-cols` for the typed columns after the item. */
export function InlineLines({ lines, heads, children, actions, note }: {
  lines: readonly Line[]; heads: readonly string[]; children: ReactNode; actions?: ReactNode; note?: string;
}) {
  return (
    <div className="record-lines">
      {lines.length === 0 ? null : (
        <div className="record-line record-heads" data-cols={heads.length - 1} aria-hidden="true">
          {[...heads, t('kit.record.amount')].map((h) => <span key={h}>{h}</span>)}
        </div>
      )}
      {children}
      {actions === undefined ? null : <div className="record-add">{actions}</div>}
      {note === undefined ? null : <p className="kit-field-hint">{note}</p>}
      <p className="record-total">{t('kit.record.untaxed')} <strong>{formatMoney(untaxed(lines))}</strong></p>
    </div>
  );
}
