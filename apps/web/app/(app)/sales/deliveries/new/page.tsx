'use client';
// A new delivery (RAD-125): a draft against a confirmed order, which gets its number only when it's posted.
import { createDelivery, getOrder, listBookings, listDeliveries } from '@radcore/lib-sales/contract';
import { listStockUnits } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { Missing } from '../../../../../components/ui/record/record.tsx';
import { useApiList, useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { DeliveryForm } from '../delivery-form.tsx';
import { linesLeft, NEW_DELIVERY } from '../delivery-values.ts';
import { MayNotSave } from '../../../may-save.tsx';

/** Where an order's one booked unit sits, for who may read bookings and stock. `settled`: nothing more to wait for. */
function useBookedPlace(orderId: string) {
  const { permissions } = useMe();
  const ask = orderId !== '' && permissions.includes('bookings:read') && permissions.includes('stock:read');
  const bookings = useApiList(listBookings, { filter: { orderId, status: 'booked' } }, { enabled: ask });
  const booked = bookings.items.length === 1 ? bookings.items[0] : undefined;
  const units = useApiList(listStockUnits, { filter: { itemId: booked?.itemId ?? '', search: booked?.serialNo ?? '' } }, { enabled: booked !== undefined });
  const place = units.items.find((u) => u.serialNo === booked?.serialNo)?.locationId ?? '';
  // Read this visit, not a copy held from before: the place becomes the form's value once.
  const settled = !ask || bookings.isFetchedAfterMount && (booked === undefined || units.isFetchedAfterMount);
  return { place, settled };
}

export default function NewDeliveryPage() {
  const router = useRouter();
  const mayWrite = useMe().permissions.includes('deliveries:write');
  const create = useApiMutation(createDelivery, { invalidates: [listDeliveries] });
  // From an order's Delivery button: its lines still to deliver, read afresh, start the form.
  const orderId = useSearchParams().get('orderId') ?? '';
  const order = useApiQuery(getOrder, { id: orderId }, { enabled: orderId !== '' });
  const booked = useBookedPlace(orderId);
  const initial = order.data === undefined ? NEW_DELIVERY : { ...NEW_DELIVERY, orderId, locationId: booked.place, lines: linesLeft(order.data.lines) };
  if (!mayWrite) return <MayNotSave action={<p><Link href="/sales/deliveries">{t('sales.back')}</Link></p>} />;
  // Only when nothing was read: a failed background refresh must not wipe a half-filled delivery.
  if (order.data === undefined && order.error !== null) return <Missing back={<p><Link href="/sales/deliveries">{t('sales.back')}</Link></p>} text={t('sales.delivery.order.failed')} error={order.error} retry={order.refetch} />;
  return (
    <>
      <h1 id="new-delivery">{t('sales.delivery.new.title')}</h1>
      {orderId !== '' && (!order.isFetchedAfterMount || !booked.settled) ? <p>{t('loading')}</p> : <DeliveryForm labelledBy="new-delivery" initial={initial} submit={t('sales.delivery.save')}
        onSubmit={async (v) => {
          const { id } = await create.submit(v);
          later(t('sales.delivery.saved'));
          router.push(`/sales/deliveries/${id}`);
        }} />}
    </>
  );
}
