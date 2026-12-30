'use client';
// A draft purchase bill rewritten whole (RAD-143 on RAD-138's updatePurchaseBill): its receipt lines named once the goods are in,
// its file attached. A posted or cancelled bill isn't a draft any more, so it's refused (`wrong_status`, worded).
import { Missing } from '../../../../../../components/ui/record/record.tsx';
import { getPurchaseBill, listPurchaseBills, updatePurchaseBill } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../../components/ui/page-router.ts';
import { later } from '../../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { NeedsCost } from '../../../shared.tsx';
import { BillForm } from '../../bill-form.tsx';
import { billToForm } from '../../bill-values.ts';
import { MaySave } from '../../../../may-save.tsx';

export default function EditPurchaseBillPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const q = useApiQuery(getPurchaseBill, { id });
  const update = useApiMutation(updatePurchaseBill, { invalidates: [getPurchaseBill, listPurchaseBills] });
  const b = q.data;
  const back = <p><Link href={`/purchases/bills/${id}`}>{t('purchases.bill.backToBill')}</Link></p>;
  // A failed re-read keeps the form and what was typed in it: only a first read that fails replaces it.
  if (q.data === undefined && q.error !== null) return <Missing back={back} text={t('purchases.bill.missing')} error={q.error} retry={q.refetch} />;
  if (b === undefined) return <p>{t('loading')}</p>;
  if (b.status !== 'draft') return <>{back}<p>{t('purchases.bill.notDraft')}</p></>;
  return (
    <MaySave by={updatePurchaseBill}>
      {back}
      <h1 id="edit-bill">{t('purchases.bill.edit.title', { invoice: b.supplierInvoiceNumber })}</h1>
      <NeedsCost><BillForm labelledBy="edit-bill" initial={billToForm(b)} supplier={{ id: b.supplierId, name: b.supplierName }} submit={t('purchases.bill.saveDraft')}
        onSubmit={async (v) => {
          await update.submit({ id, ...v });
          later(t('purchases.bill.saved'));
          router.push(`/purchases/bills/${id}`);
        }} /></NeedsCost>
    </MaySave>
  );
}
