'use client';
// A new stock count (RAD-144): a draft, which posts only when someone else approves it.
import { createStockCount, listStockCounts } from '@radcore/lib-stock/contract';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useState } from 'react';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { CountForm, newCount } from '../count-form.tsx';
import { MaySave } from '../../../may-save.tsx';

export default function NewStockCountPage() {
  const router = useRouter();
  const create = useApiMutation(createStockCount, { invalidates: [listStockCounts] });
  const [initial] = useState(newCount);
  return (
    <MaySave by={createStockCount}>
      <h1 id="new-count">{t('stock.count.new.title')}</h1>
      <CountForm labelledBy="new-count" initial={initial} submit={t('stock.count.save')}
        onSubmit={async (v) => {
          const { id } = await create.submit(v);
          later(t('stock.saved'));
          router.push(`/stock/counts/${id}`);
        }} />
    </MaySave>
  );
}
