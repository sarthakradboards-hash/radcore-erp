'use client';
// Lines edited in place (RAD-221): each line's fieldset becomes a row on a wide screen, with the total underneath.
// Amounts are decimal strings added with lib-common, never floats; the server works out the ones that count.
import { dec, formatMoney, roundMoney, sum } from '@radcore/lib-common';
import type { ReactNode } from 'react';
import { t } from '../../../lib/i18n/index.ts';
import './record.css';

const NUMBER = /^\d+(\.\d+)?$/;

/** The lines' amounts before tax: quantity × rate less the discount, leaving out a line that isn't all typed yet. */
export function untaxed(lines: readonly { qty: string; rate: string; discountPercent?: string }[]) {
  return sum(lines.flatMap(({ qty, rate, discountPercent = '0' }) => {
    const parts = [qty.trim(), rate.trim(), discountPercent.trim()] as const;
    if (!parts.every((p) => NUMBER.test(p))) return [];
    return [roundMoney(dec(parts[0]).times(dec(parts[1])).times(dec('100').minus(dec(parts[2]))).div('100'))];
  })).toFixed(2);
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

/** `lines` are the item lines only. `actions` are the add buttons, laid in a row that wraps at 320 px. */
export function InlineLines({ lines, children, actions }: { lines: Parameters<typeof untaxed>[0]; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="record-lines">
      {children}
      {actions === undefined ? null : <div className="record-add">{actions}</div>}
      <p className="record-total">{t('kit.record.untaxed')} <strong>{formatMoney(untaxed(lines))}</strong></p>
    </div>
  );
}
