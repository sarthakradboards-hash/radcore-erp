'use client';
// A new delivery (RAD-125): a draft against a confirmed order, which gets its number only when it's posted.
import { PageState } from '../../../../../components/ui/page-state.tsx';
import { createDelivery, getOrder, listDeliveries } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { Missing } from '../../../../../components/ui/record/record.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { DeliveryForm } from '../delivery-form.tsx';
import { linesLeft, NEW_DELIVERY } from '../delivery-values.ts';

export default function NewDeliveryPage() {
  const router = useRouter();
  const mayWrite = useMe().permissions.includes('deliveries:write');
  const create = useApiMutation(createDelivery, { invalidates: [listDeliveries] });
  // From an order's Delivery button: its lines still to deliver, read afresh, start the form.
  const orderId = useSearchParams().get('orderId') ?? '';
  const order = useApiQuery(getOrder, { id: orderId }, { enabled: orderId !== '' });
  const initial = order.data === undefined ? NEW_DELIVERY : { ...NEW_DELIVERY, orderId, lines: linesLeft(order.data.lines) };
  if (!mayWrite) return <PageState title={t('state.noAccess')} action={<p><Link href="/sales/deliveries">{t('sales.back')}</Link></p>}><p>{t('sales.delivery.err.forbidden')}</p></PageState>;
  // Only when nothing was read: a failed background refresh must not wipe a half-filled delivery.
  if (order.data === undefined && order.error !== null) return <Missing back={<p><Link href="/sales/deliveries">{t('sales.back')}</Link></p>} text={t('sales.delivery.order.failed')} error={order.error} retry={order.refetch} />;
  return (
    <>
      <h1 id="new-delivery">{t('sales.delivery.new.title')}</h1>
      {orderId !== '' && !order.isFetchedAfterMount ? <p>{t('loading')}</p> : <DeliveryForm labelledBy="new-delivery" initial={initial} submit={t('sales.delivery.save')}
        onSubmit={async (v) => {
          const { id } = await create.submit(v);
          later(t('sales.delivery.saved'));
          router.push(`/sales/deliveries/${id}`);
        }} />}
    </>
  );
}
