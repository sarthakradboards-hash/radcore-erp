'use client';
// Editing a draft delivery return (RAD-125): it is rewritten whole. A posted return is never edited (it is cancelled).
import { Missing } from '../../../../../../components/ui/record/record.tsx';
import { getDeliveryReturn, listDeliveryReturns, updateDeliveryReturn } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../../components/ui/page-router.ts';
import { useMe } from '../../../../../../components/shell/session-provider.tsx';
import { later } from '../../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { asWritten } from '../../../../admin/decimal.ts';
import { ReturnForm } from '../../return-form.tsx';
import { batchKey } from '../../return-values.ts';
import { saidOf } from '../../condition-values.ts';
import { MayNotSave } from '../../../../may-save.tsx';

export default function EditDeliveryReturnPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const mayWrite = useMe().permissions.includes('deliveries:write');
  const q = useApiQuery(getDeliveryReturn, { id }, { enabled: mayWrite });
  const update = useApiMutation(updateDeliveryReturn, { invalidates: [getDeliveryReturn, listDeliveryReturns] });
  const ret = q.data;
  const back = <p><Link href={`/sales/delivery-returns/${id}`}>{t('sales.back')}</Link></p>;
  if (!mayWrite) return <MayNotSave action={back} />;
  // A failed re-read keeps the form and what was typed in it: only a first read that fails replaces it.
  if (q.data === undefined && q.error !== null) return <Missing back={back} text={t('sales.missing')} error={q.error} retry={q.refetch} />;
  if (ret === undefined) return <p>{t('loading')}</p>;
  if (ret.status !== 'draft') return <>{back}<p role="alert" className="kit-form-alert">{t('sales.err.wrong_status')}</p></>;
  return (
    <>
      {back}
      <h1 id="edit-return">{t('sales.return.edit.title')}</h1>
      <ReturnForm labelledBy="edit-return" submit={t('sales.return.save')}
        initial={{ deliveryId: ret.deliveryId, locationId: ret.locationId, businessDate: ret.businessDate, reason: ret.reason ?? '', notes: ret.notes ?? '',
          lines: ret.lines.map((l) => ({
            deliveryLineId: l.deliveryLineId, itemId: l.itemId, label: `${l.name} (${l.sku})`, qty: asWritten(l.qty), serials: [...l.serials], conditions: saidOf(l.serials, l.conditions),
            pick: Object.fromEntries(l.batches.map((b) => [batchKey(b.batchId), asWritten(b.qty)])),
          })) }}
        onSubmit={async (v) => {
          await update.submit({ id, ...v });
          later(t('sales.return.saved'));
          router.push(`/sales/delivery-returns/${id}`);
        }} />
    </>
  );
}
