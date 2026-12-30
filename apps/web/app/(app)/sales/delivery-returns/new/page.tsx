'use client';
// A new delivery return (RAD-125): a draft taking goods back from a posted delivery, which gets its number only when it's posted.
// From a delivery's Return button (RAD-246), that delivery's lines, read afresh, start the form.
import { PageState } from '../../../../../components/ui/page-state.tsx';
import { createDeliveryReturn, getDelivery, listDeliveryReturns } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { Missing } from '../../../../../components/ui/record/record.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ReturnForm } from '../return-form.tsx';
import { NEW_RETURN, returnLines } from '../return-values.ts';

export default function NewDeliveryReturnPage() {
  const router = useRouter();
  const mayWrite = useMe().permissions.includes('deliveries:write');
  const create = useApiMutation(createDeliveryReturn, { invalidates: [listDeliveryReturns] });
  const deliveryId = useSearchParams().get('deliveryId') ?? '';
  const delivery = useApiQuery(getDelivery, { id: deliveryId }, { enabled: deliveryId !== '' });
  const initial = delivery.data === undefined ? NEW_RETURN : { ...NEW_RETURN, deliveryId, lines: returnLines(delivery.data) };
  if (!mayWrite) return <PageState title={t('state.noAccess')} action={<p><Link href="/sales/delivery-returns">{t('sales.back')}</Link></p>}><p>{t('sales.return.err.forbidden')}</p></PageState>;
  // Only when nothing was read: a failed background refresh must not wipe a half-filled return.
  if (delivery.data === undefined && delivery.error !== null) return <Missing back={<p><Link href="/sales/delivery-returns">{t('sales.back')}</Link></p>} text={t('sales.return.delivery.failed')} error={delivery.error} retry={delivery.refetch} />;
  return (
    <>
      <h1 id="new-return">{t('sales.return.new.title')}</h1>
      {deliveryId !== '' && !delivery.isFetchedAfterMount ? <p>{t('loading')}</p> : <ReturnForm labelledBy="new-return" initial={initial} submit={t('sales.return.save')}
        onSubmit={async (v) => {
          const { id } = await create.submit(v);
          later(t('sales.return.saved'));
          router.push(`/sales/delivery-returns/${id}`);
        }} />}
    </>
  );
}
