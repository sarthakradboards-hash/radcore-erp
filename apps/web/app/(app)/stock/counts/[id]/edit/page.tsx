'use client';
// Editing a draft count (RAD-144): it's rewritten whole. A posted or cancelled count isn't edited.
import { Missing } from '../../../../../../components/ui/record/record.tsx';
import { momentToIndiaTime } from '@radcore/lib-common';
import { getStockCount, listStockCounts, updateStockCount } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../../components/ui/page-router.ts';
import { later } from '../../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { asWritten } from '../../../../admin/decimal.ts';
import { CountForm } from '../../count-form.tsx';
import { MaySave } from '../../../../may-save.tsx';

export default function EditStockCountPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const q = useApiQuery(getStockCount, { id });
  const update = useApiMutation(updateStockCount, { invalidates: [getStockCount, listStockCounts] });
  const c = q.data;
  const back = <p><Link href={`/stock/counts/${id}`}>{t('stock.count.back')}</Link></p>;
  // A failed re-read keeps the form and what was typed in it: only a first read that fails replaces it.
  if (q.data === undefined && q.error !== null) return <Missing back={back} text={t('stock.count.missing')} error={q.error} retry={q.refetch} />;
  if (c === undefined) return <p>{t('loading')}</p>;
  if (c.status !== 'draft') return <>{back}<p role="alert" className="kit-form-alert">{t('stock.err.wrong_status')}</p></>;
  return (
    <MaySave by={updateStockCount}>
      {back}
      <h1 id="edit-count">{t('stock.count.edit.title')}</h1>
      <CountForm labelledBy="edit-count" submit={t('stock.count.save')}
        place={{ id: c.locationId, name: c.locationName }}
        initial={{ locationId: c.locationId, countedAt: momentToIndiaTime(c.countedAt), businessDate: c.businessDate, reason: c.reason,
          lines: c.lines.map((l) => ({ itemId: l.itemId, batchId: l.batchId ?? '', qty: asWritten(l.found), serials: l.serials.join('\n') })) }}
        onSubmit={async (v) => {
          await update.submit({ id, ...v });
          later(t('stock.saved'));
          router.push(`/stock/counts/${id}`);
        }} />
    </MaySave>
  );
}
