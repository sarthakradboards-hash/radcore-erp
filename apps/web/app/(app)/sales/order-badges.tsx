// What an order shows beside its status (RAD-256): delivered, billed and whether the stock is there. Each badge says it in words, so its
// colour is never the only sign. "Ready" says it isn't reserved, since two orders can both be ready for the same goods.
import { t } from '../../../lib/i18n/index.ts';
import '../../../components/ui/table/table.css';

export const PROGRESS = ['none', 'part', 'all'] as const;
export type Progress = (typeof PROGRESS)[number];
const TONE = { none: 'neutral', part: 'warn', all: 'ok', ready: 'info', waiting: 'warn' } as const;

export function ProgressBadge({ of, value }: { of: 'delivered' | 'invoiced'; value: Progress | null }) {
  return value === null ? null : <span className="kit-badge" data-tone={TONE[value]}>{t(`sales.order.${of}.${value}`)}</span>;
}

export function StockBadge({ value }: { value: 'ready' | 'waiting' | null }) {
  return value === null ? null : <span className="kit-badge" data-tone={TONE[value]}>{t(`sales.order.stock.${value}`)}</span>;
}
