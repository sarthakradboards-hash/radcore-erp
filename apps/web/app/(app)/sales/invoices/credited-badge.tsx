// A credited invoice says so beside its payment status, which a note on a paid invoice leaves at Paid (RAD-278, D-038).
import { dec } from '@radcore/lib-common';
import { t } from '../../../../lib/i18n/index.ts';

export function CreditedBadge({ credited, full }: { credited: string; full: boolean }) {
  if (!dec(credited).gt(0)) return null;
  return <span className="kit-badge" data-tone="warn">{t(full ? 'sales.invoice.credited' : 'sales.invoice.credited.part')}</span>;
}
