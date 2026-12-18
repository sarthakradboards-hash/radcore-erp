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

export function InlineLines({ lines, children }: { lines: Parameters<typeof untaxed>[0]; children: ReactNode }) {
  return (
    <div className="record-lines">
      {children}
      <p className="record-total">{t('kit.record.untaxed')} <strong>{formatMoney(untaxed(lines))}</strong></p>
    </div>
  );
}
