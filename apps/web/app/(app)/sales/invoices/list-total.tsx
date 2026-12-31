// An invoice's total in a list (RAD-277): a draft's stored figure is zero until it posts, so it shows a dash with words
// for a screen reader; its own page works the total out.
import { formatMoney } from '@radcore/lib-common';
import { t } from '../../../../lib/i18n/index.ts';
import type { InvoiceRow } from './shared.ts';

export const listTotal = (i: InvoiceRow) => (i.status === 'draft'
  ? <><span aria-hidden="true">—</span><span className="visually-hidden">{t('sales.invoice.noListTotal')}</span></>
  : formatMoney(i.total));
