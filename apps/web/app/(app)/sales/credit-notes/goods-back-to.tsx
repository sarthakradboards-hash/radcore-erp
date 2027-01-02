'use client';
// Where a waiting credit note's goods come back to, on its row in an approvals list (RAD-278): nothing for a value credit.
import { getCreditNote } from '@radcore/lib-sales/contract';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { PlaceName } from '../deliveries/shared.tsx';

export function GoodsBackTo({ id }: { id: string }) {
  const place = useApiQuery(getCreditNote, { id }).data?.locationId;
  return place == null ? null : <span className="kit-field-hint">{t('sales.credit.goodsBackTo')} <PlaceName id={place} /></span>;
}
