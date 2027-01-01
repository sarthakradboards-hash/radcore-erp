'use client';
// Editing a draft adjustment (RAD-144): it's rewritten whole. A posted or cancelled adjustment isn't edited.
import { Missing } from '../../../../../../components/ui/record/record.tsx';
import { getStockAdjustment, listStockAdjustments, updateStockAdjustment } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../../components/ui/page-router.ts';
import { later } from '../../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { asWritten } from '../../../../admin/decimal.ts';
import { batchKey } from '../../../../sales/deliveries/stock-pick.tsx';
import { AdjustmentForm } from '../../adjustment-form.tsx';
import { MaySave } from '../../../../may-save.tsx';

export default function EditStockAdjustmentPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const q = useApiQuery(getStockAdjustment, { id });
  const update = useApiMutation(updateStockAdjustment, { invalidates: [getStockAdjustment, listStockAdjustments] });
  const a = q.data;
  const back = <p><Link href={`/stock/adjustments/${id}`}>{t('stock.adjustment.back')}</Link></p>;
  // A failed re-read keeps the form and what was typed in it: only a first read that fails replaces it.
  if (q.data === undefined && q.error !== null) return <Missing back={back} text={t('stock.adjustment.missing')} error={q.error} retry={q.refetch} />;
  if (a === undefined) return <p>{t('loading')}</p>;
  if (a.status !== 'draft') return <>{back}<p role="alert" className="kit-form-alert">{t('stock.err.wrong_status')}</p></>;
  return (
    <MaySave by={updateStockAdjustment}>
      {back}
      <h1 id="edit-adjustment">{t('stock.adjustment.edit.title')}</h1>
      <AdjustmentForm labelledBy="edit-adjustment" submit={t('stock.adjustment.save')}
        place={{ id: a.locationId, name: a.locationName }}
        initial={{ locationId: a.locationId, businessDate: a.businessDate, reason: a.reason,
          lines: a.lines.map((l) => ({ itemId: l.itemId, direction: l.direction, qty: asWritten(l.qty),
            pick: Object.fromEntries(l.batches.map((b) => [batchKey(b.batchId), asWritten(b.qty)])),
            serials: l.direction === 'out' ? l.serials.map((s) => s.serialNo) : [],
            unitsText: l.direction === 'in' ? l.serials.map((s) => (s.chassisNo === null ? s.serialNo : `${s.serialNo}, ${s.chassisNo}`)).join('\n') : '',
            condition: l.condition ?? '', batchId: l.direction === 'in' ? l.batches[0]?.batchId ?? '' : '' })) }}
        onSubmit={async (v) => {
          await update.submit({ id, ...v });
          later(t('stock.saved'));
          router.push(`/stock/adjustments/${id}`);
        }} />
    </MaySave>
  );
}
