'use client';
import { createImportShipment, listImportShipments } from '@radcore/lib-purchasing/contract';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { MaySave } from '../../../may-save.tsx';
import { NeedsCost } from '../../shared.tsx';
import { blankShipment, ShipmentForm } from '../shipment-form.tsx';

export default function NewShipmentPage() {
  const router = useRouter();
  const create = useApiMutation(createImportShipment, { invalidates: [listImportShipments] });
  return (
    <MaySave by={createImportShipment}>
      <h1 id="new-shipment">{t('purchases.shipment.new')}</h1>
      <NeedsCost><ShipmentForm labelledBy="new-shipment" initial={blankShipment()} onSubmit={async (v) => {
        const r = await create.submit(v);
        later(t('purchases.shipment.saved'));
        router.push(`/purchases/shipments/${r.id}`);
      }} /></NeedsCost>
    </MaySave>
  );
}
