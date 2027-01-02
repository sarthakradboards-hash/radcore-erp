'use client';
// A new supplier return (RAD-143 on RAD-140's createSupplierReturn): saved as a draft, then posted from its page.
import { createSupplierReturn, getGoodsReceipt, listSupplierReturns } from '@radcore/lib-purchasing/contract';
import { useSearchParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ReturnForm } from '../return-form.tsx';
import { blankReturn } from '../return-values.ts';
import { ReadFailed } from '../../shared.tsx';
import { MaySave } from '../../../may-save.tsx';

export default function NewSupplierReturnPage() {
  const router = useRouter();
  const create = useApiMutation(createSupplierReturn, { invalidates: [listSupplierReturns] });
  // From a receipt's "Return rejected goods": its supplier, rejects place and the receipt itself are already picked.
  const receiptId = useSearchParams().get('receiptId');
  const from = useApiQuery(getGoodsReceipt, { id: receiptId ?? '' }, { enabled: receiptId !== null });
  const r = from.data;
  return (
    <MaySave by={createSupplierReturn}>
      <h1 id="new-return">{t('purchases.return.new.title')}</h1>
      {from.error === null ? null : <ReadFailed message={t('purchases.pick.receiptFailed')} retry={() => { void from.refetch(); }} />}
      {receiptId !== null && r === undefined && from.error === null ? <p>{t('loading')}</p> : (
        <ReturnForm labelledBy="new-return"
          {...(r === undefined ? { initial: blankReturn() } : {
            initial: { ...blankReturn(), supplierId: r.supplierId, locationId: r.rejectsLocationId ?? '' },
            supplier: { id: r.supplierId, name: r.supplierName }, receipt: r,
          })}
          onSubmit={async (v) => {
            const made = await create.submit(v);
            later(t('purchases.return.saved'));
            router.push(`/purchases/returns/${made.id}`);
          }} />
      )}
    </MaySave>
  );
}
