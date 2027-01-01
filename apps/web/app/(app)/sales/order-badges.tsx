// What an order shows beside its status (RAD-256): delivered, billed and whether the stock is there. Each badge says it in words, so its
// colour is never the only sign. The screens say beside them that
// "Ready" reserves nothing.
import { t } from '../../../lib/i18n/index.ts';
import '../../../components/ui/table/table.css';

export const PROGRESS = ['none', 'part', 'all'] as const;
export type Progress = (typeof PROGRESS)[number];
const TONE = { none: 'neutral', part: 'warn', all: 'ok', ready: 'info', waiting: 'warn' } as const;

export function ProgressBadge({ of, value, inTransit }: { of: 'delivered' | 'invoiced'; value: Progress | null; inTransit?: boolean }) {
  if (value === null) return null;
  const sent = inTransit === true && value !== 'none';
  return <span className="kit-badge" data-tone={sent ? 'info' : TONE[value]}>{t(sent ? `sales.order.dispatched.${value}` : `sales.order.${of}.${value}`)}</span>;
}

export function StockBadge({ value }: { value: 'ready' | 'waiting' | null }) {
  return value === null ? null : <span className="kit-badge" data-tone={TONE[value]}>{t(`sales.order.stock.${value}`)}</span>;
}
