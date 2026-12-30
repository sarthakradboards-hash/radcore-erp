'use client';
// A draft supplier return rewritten whole (RAD-143 on RAD-140's updateSupplierReturn). Its supplier is fixed once saved.
import { Missing } from '../../../../../../components/ui/record/record.tsx';
import { getSupplierReturn, listSupplierReturns, updateSupplierReturn } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../../components/ui/page-router.ts';
import { later } from '../../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { ReturnForm } from '../../return-form.tsx';
import { returnToForm } from '../../return-values.ts';
import { MaySave } from '../../../../may-save.tsx';

export default function EditSupplierReturnPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const q = useApiQuery(getSupplierReturn, { id });
  const update = useApiMutation(updateSupplierReturn, { invalidates: [getSupplierReturn, listSupplierReturns] });
  const r = q.data;
  const back = <p><Link href={`/purchases/returns/${id}`}>{t('purchases.return.backToReturn')}</Link></p>;
  // A failed re-read keeps the form and what was typed in it: only a first read that fails replaces it.
  if (q.data === undefined && q.error !== null) return <Missing back={back} text={t('purchases.return.missing')} error={q.error} retry={q.refetch} />;
  if (r === undefined) return <p>{t('loading')}</p>;
  if (r.status !== 'draft') return <>{back}<p>{t('purchases.return.notDraft')}</p></>;
  return (
    <MaySave by={updateSupplierReturn}>
      {back}
      <h1 id="edit-return">{t('purchases.return.edit.title')}</h1>
      <ReturnForm labelledBy="edit-return" initial={returnToForm(r)} supplier={{ id: r.supplierId, name: r.supplierName }}
        onSubmit={async (v) => {
          // The supplier is fixed once saved, so the update doesn't take it.
          await update.submit({ id, businessDate: v.businessDate, locationId: v.locationId, reason: v.reason, notes: v.notes, lines: v.lines });
          later(t('purchases.return.saved'));
          router.push(`/purchases/returns/${id}`);
        }} />
    </MaySave>
  );
}
