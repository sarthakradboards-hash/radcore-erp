'use client';
// Said where a place has none of a line's item (RAD-277): a warning, and the places that do hold it, as far as the
// person may see them (the server's own scope on GET /stock/positions). Rejects are not stock to sell from, so are not named.
import { dec } from '@radcore/lib-common';
import { listStockOnHand } from '@radcore/lib-stock/contract';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';

export function StockElsewhere({ itemId, locationId, place }: { itemId: string; locationId: string; place: string }) {
  const rows = useApiQuery(listStockOnHand, { filter: { itemId }, limit: 50 }).data?.items ?? [];
  const places = rows.filter((r) => r.locationId !== locationId && r.locationKind !== 'rejected' && dec(r.qty).gt(0)).map((r) => r.locationName);
  return (
    <p role="status" className="auth-notice">
      {t('sales.delivery.form.none', { place })}{places.length === 0 ? null : <> {t('sales.delivery.form.none.held', { places: places.join(', ') })}</>}
    </p>
  );
}
