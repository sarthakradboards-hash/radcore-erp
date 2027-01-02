// The status column of the quote and order lists, shared with a customer's history so both say the same words (RAD-278).
import type { Column } from '../../../components/ui/table/data-table.tsx';
import { t } from '../../../lib/i18n/index.ts';
import type { OrderRow, QuoteRow } from './shared.tsx';
import { isPast } from './status.ts';

const also = (text: string) => <> <span className="kit-badge" data-tone="warn">{text}</span></>;

export const quoteStatus: Column<QuoteRow> = { id: 'status', header: t('sales.status'),
  cell: (q) => t(q.orderWaiting ? 'sales.quote.status.waiting' : `sales.quote.status.${q.status}`),
  beside: (q) => (q.status === 'sent' && isPast(q.validUntil) ? also(t('sales.quote.pastDate')) : null) };

/** An order's status in words. A closed one with goods delivered and not billed says so (RAD-278 D-021). */
export const orderWord = (status: OrderRow['status'], toInvoice: boolean) => t(status === 'closed' && toInvoice ? 'sales.order.status.closedToInvoice' : `sales.order.status.${status}`);
/** What a row's own words can tell of that, with no other read: with both delivery and billing part done, they can't. */
const unbilled = (o: OrderRow) => o.invoiced !== 'all' && (o.delivered === 'all' || (o.delivered === 'part' && o.invoiced === 'none'));
export const orderStatus: Column<OrderRow> = { id: 'status', header: t('sales.status'), cell: (o) => orderWord(o.status, unbilled(o)),
  beside: (o) => (o.waitingApproval ? also(t('sales.order.waitingApproval')) : null) };
