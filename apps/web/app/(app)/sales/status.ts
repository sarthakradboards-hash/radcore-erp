// Where a document is on its way (RAD-125): the usual path of statuses, and for one that left it (a quote declined or
// expired, an order cancelled) the same path ending at where it stopped. The server says the status; this only draws it.
import { dec, indiaDate } from '@radcore/lib-common';
import { t } from '../../../lib/i18n/index.ts';

type Step = { key: string; label: string };

// A quote and the order it becomes are one form, so they share one bar: Quotation, Sent, Sales Order (RAD-222).
const SALE_PATH = ['draft', 'sent', 'confirmed'] as const;
const saleWord = { draft: 'sales.bar.quotation', sent: 'sales.quote.status.sent', confirmed: 'sales.bar.order' } as const;

/** The steps to show: the path, or for a status off it the path up to its last step, which the status replaces. */
function stepsFor(path: readonly string[], status: string, word: (status: string) => string): Step[] {
  const keys = path.includes(status) ? path : [...path.slice(0, -1), status];
  return keys.map((key) => ({ key, label: word(key) }));
}

/** An accepted quote is a sales order. */
export const quoteSteps = (status: string) => stepsFor(SALE_PATH, status === 'accepted' ? 'confirmed' : status,
  (s) => (s in saleWord ? t(saleWord[s as 'draft']) : t(`sales.quote.status.${s as 'declined'}`)));
/** A closed or cancelled order goes one step past Sales Order. */
export const orderSteps = (status: string) => [...SALE_PATH, ...(status === 'closed' || status === 'cancelled' ? [status] : [])]
  .map((key) => ({ key, label: key in saleWord ? t(saleWord[key as 'draft']) : t(`sales.order.status.${key as 'closed'}`) }));

/** What each line of an order still has to deliver and to invoice, and the order's invoice status. A closed or
 * cancelled order delivers nothing more. */
export function orderProgress(status: string, lines: readonly { qty: string; delivered: string; invoiced: string }[]) {
  const left = (a: string, b: string) => { const d = dec(a).minus(b); return d.gt(0) ? d.toString() : '0'; };
  const done = status === 'closed' || status === 'cancelled';
  const out = lines.map((l) => ({ toDeliver: done ? '0' : left(l.qty, l.delivered), toInvoice: left(l.delivered, l.invoiced) }));
  const billed = lines.every((l) => dec(l.invoiced).gte(done ? l.delivered : l.qty)) && lines.some((l) => dec(l.invoiced).gt(0));
  const invoice: 'to_invoice' | 'invoiced' | 'nothing' = out.some((l) => l.toInvoice !== '0') ? 'to_invoice' : billed ? 'invoiced' : 'nothing';
  return { lines: out, invoice };
}

/** A document that is drafted, then posted, and perhaps cancelled after it was posted: the bar runs on to Cancelled. */
function postedSteps(status: string, word: (status: string) => string): Step[] {
  return (status === 'cancelled' ? ['draft', 'posted', 'cancelled'] : ['draft', 'posted']).map((key) => ({ key, label: word(key) }));
}
/** A booking runs from booked to delivered, or ends cancelled. */
export const bookingSteps = (status: string) => (status === 'cancelled' ? ['booked', 'cancelled'] : ['booked', 'delivered'])
  .map((key) => ({ key, label: t(`sales.booking.status.${key as 'booked'}`) }));
export const creditSteps = (status: string) => postedSteps(status, (s) => t(`sales.credit.status.${s as 'draft'}`));
export const invoiceSteps = (status: string) => postedSteps(status, (s) => t(`sales.invoice.status.${s as 'draft'}`));
export const deliverySteps = (status: string) => postedSteps(status, (s) => t(`sales.delivery.status.${s as 'draft'}`));
export const returnSteps = (status: string) => postedSteps(status, (s) => t(`sales.return.status.${s as 'draft'}`));

/** A quote's valid-until that is behind us: warned about, never blocked (RAD-278). */
export const isPast = (validUntil: string | null): boolean => validUntil !== null && validUntil < indiaDate(new Date());
