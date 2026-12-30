'use client';
// Changing a draft arrival (RAD-143): it is rewritten whole, keeping its purchase order. A posted receipt is never edited (it is cancelled).
import { PageState } from '../../../../../../components/ui/page-state.tsx';
import { Missing } from '../../../../../../components/ui/record/record.tsx';
import { getGoodsReceipt, getPurchaseOrder, listGoodsReceipts, updateGoodsReceipt } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../../components/ui/page-router.ts';
import { useMe } from '../../../../../../components/shell/session-provider.tsx';
import { later } from '../../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { asWritten } from '../../../../admin/decimal.ts';
import { ArrivalForm } from '../../arrival-form.tsx';
import { orderLineInfo } from '../../arrival-values.ts';

export default function EditArrivalPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const mayWrite = useMe().permissions.includes('inward:write');
  const q = useApiQuery(getGoodsReceipt, { id });
  const update = useApiMutation(updateGoodsReceipt, { invalidates: [getGoodsReceipt, listGoodsReceipts] });
  const receipt = q.data;
  // The order's lines say what was ordered and has come in, for the hint under each quantity; the form waits for them, or for their refusal.
  const order = useApiQuery(getPurchaseOrder, { id: receipt?.orderId ?? '' }, { enabled: receipt !== undefined });
  const back = <p><Link href={`/purchases/receipts/${id}`}>{t('inward.back')}</Link></p>;
  if (!mayWrite) return <PageState title={t('state.noAccess')} action={back}><p>{t('inward.err.forbidden')}</p></PageState>;
  // A failed re-read keeps the form and what was typed in it: only a first read that fails replaces it.
  if (q.data === undefined && q.error !== null) return <Missing back={back} text={t('inward.missing')} error={q.error} retry={q.refetch} />;
  if (receipt === undefined || order.isPending) return <p>{t('loading')}</p>;
  if (receipt.status !== 'draft') return <>{back}<p role="alert" className="kit-form-alert">{t('sales.err.wrong_status')}</p></>;
  return (
    <>
      {back}
      <h1 id="edit-arrival">{t('inward.form.edit.title')}</h1>
      <ArrivalForm labelledBy="edit-arrival" submit={t('inward.form.save')} fixedOrder
        initial={{ orderId: receipt.orderId, businessDate: receipt.businessDate, locationId: receipt.locationId, rejectsLocationId: receipt.rejectsLocationId,
          supplierRef: receipt.supplierRef ?? '', notes: receipt.notes ?? '',
          lines: receipt.lines.map((l) => ({ orderLineId: l.orderLineId, label: `${l.name} (${l.sku})`, info: orderLineInfo(order.data, l.orderLineId), received: asWritten(l.received) })) }}
        onSubmit={async (v) => {
          await update.submit({ id, ...v });
          later(t('inward.form.saved'));
          router.push(`/purchases/receipts/${id}`);
        }} />
    </>
  );
}
