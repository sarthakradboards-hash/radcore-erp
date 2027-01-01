// The status column of the quote and order lists, shared with a customer's history so both say the same words (RAD-278).
import type { Column } from '../../../components/ui/table/data-table.tsx';
import { t } from '../../../lib/i18n/index.ts';
import type { OrderRow, QuoteRow } from './shared.tsx';
import { isPast } from './status.ts';

const also = (text: string) => <> <span className="kit-badge" data-tone="warn">{text}</span></>;

export const quoteStatus: Column<QuoteRow> = { id: 'status', header: t('sales.status'),
  cell: (q) => t(q.orderWaiting ? 'sales.quote.status.waiting' : `sales.quote.status.${q.status}`),
  beside: (q) => (q.status === 'sent' && isPast(q.validUntil) ? also(t('sales.quote.pastDate')) : null) };

export const orderStatus: Column<OrderRow> = { id: 'status', header: t('sales.status'), cell: (o) => t(`sales.order.status.${o.status}`),
  beside: (o) => (o.waitingApproval ? also(t('sales.order.waitingApproval')) : null) };
