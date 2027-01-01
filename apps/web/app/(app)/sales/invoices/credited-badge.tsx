// A credited invoice says so beside its payment status, which a note on a paid invoice leaves at Paid (RAD-278, D-038).
import { dec } from '@radcore/lib-common';
import { t } from '../../../../lib/i18n/index.ts';

export function CreditedBadge({ total, credited }: { total: string; credited: string }) {
  if (!dec(credited).gt(0)) return null;
  return <span className="kit-badge" data-tone="warn">{t(dec(credited).lt(total) ? 'sales.invoice.credited.part' : 'sales.invoice.credited')}</span>;
}
