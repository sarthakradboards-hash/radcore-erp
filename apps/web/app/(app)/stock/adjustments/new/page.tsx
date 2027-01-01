'use client';
// A new stock adjustment (RAD-144): a draft, which posts only when someone else approves it.
import { createStockAdjustment, listStockAdjustments } from '@radcore/lib-stock/contract';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useState } from 'react';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { AdjustmentForm, newAdjustment } from '../adjustment-form.tsx';
import { MaySave } from '../../../may-save.tsx';

export default function NewStockAdjustmentPage() {
  const router = useRouter();
  const create = useApiMutation(createStockAdjustment, { invalidates: [listStockAdjustments] });
  const [initial] = useState(newAdjustment);
  return (
    <MaySave by={createStockAdjustment}>
      <h1 id="new-adjustment">{t('stock.adjustment.new.title')}</h1>
      <AdjustmentForm labelledBy="new-adjustment" initial={initial} submit={t('stock.adjustment.save')}
        onSubmit={async (v) => {
          const { id } = await create.submit(v);
          later(t('stock.saved'));
          router.push(`/stock/adjustments/${id}`);
        }} />
    </MaySave>
  );
}
