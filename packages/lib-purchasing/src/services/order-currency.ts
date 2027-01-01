// A purchase order's currency (D-001): whose it may be, and its lines' rates turned into rupees.
import { dec, unitPriceString } from '@radcore/lib-common';
import { AppError } from '@radcore/lib-platform';

export type LineIn = { itemId: string; qty: string; rate: string; foreignRate?: string | null };
type Currency = { currency?: string | null | undefined; fxRate?: string | null | undefined };

/** An overseas supplier's order is in its currency, at a rate to the rupee; anyone else's is in rupees (D-001). */
export function checkCurrency(supplier: { name: string; overseas: boolean; currency: string | null }, o: Currency): void {
  const has = o.currency != null && o.fxRate != null;
  const refuse = (code: 'currency_needed' | 'currency_not_taken', message: string) => {
    throw new AppError(code, message, [{ path: ['currency'], code, message }]);
  };
  if (supplier.overseas && !has) refuse('currency_needed', `${supplier.name} is overseas: give the order’s currency and its rate in rupees`);
  if (!supplier.overseas && (o.currency != null || o.fxRate != null)) refuse('currency_not_taken', `${supplier.name} is paid in rupees`);
  if (supplier.overseas && supplier.currency !== null && o.currency !== supplier.currency) {
    refuse('currency_not_taken', `${supplier.name} is paid in ${supplier.currency}`);
  }
}

/** The lines as they're kept: the rate in rupees, and beside it the rate as ordered where that was another currency. */
export const inRupees = (o: Currency, lines: readonly LineIn[]): LineIn[] => lines.map((l, n) => {
  if (o.fxRate == null) return { ...l, foreignRate: null };
  const rupees = unitPriceString().safeParse(dec(l.rate).times(dec(o.fxRate)).toFixed(6));
  if (!rupees.success) {
    throw new AppError('rate_too_large', 'At this rate of exchange a line’s rate in rupees is too large',
      [{ path: ['lines', n, 'rate'], code: 'rate_too_large', message: 'Too large in rupees' }]);
  }
  return { ...l, rate: rupees.data, foreignRate: l.rate };
});
