'use client';
// A new purchase order (RAD-143): a draft, which gets its number only when it's placed.
import { createPurchaseOrder, listPurchaseOrders } from '@radcore/lib-purchasing/contract';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { NeedsCost } from '../../shared.tsx';
import { NEW_PO, PoForm } from '../po-form.tsx';
import { MaySave } from '../../../may-save.tsx';

export default function NewPurchaseOrderPage() {
  const router = useRouter();
  const create = useApiMutation(createPurchaseOrder, { invalidates: [listPurchaseOrders] });
  return (
    <MaySave by={createPurchaseOrder}>
      <h1 id="new-po">{t('purchases.order.new.title')}</h1>
      <NeedsCost><PoForm labelledBy="new-po" initial={NEW_PO} submit={t('purchases.order.save')}
        onSubmit={async (v) => {
          const { id } = await create.submit(v);
          later(t('purchases.order.saved'));
          router.push(`/purchases/orders/${id}`);
        }} /></NeedsCost>
    </MaySave>
  );
}
