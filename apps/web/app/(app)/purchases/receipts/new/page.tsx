'use client';
// A new arrival (RAD-143): a draft against a placed purchase order. It gets its number only when QC posts it.
import { createGoodsReceipt, listGoodsReceipts } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ArrivalForm } from '../arrival-form.tsx';
import { NEW_ARRIVAL } from '../arrival-values.ts';
import { MayNotSave } from '../../../may-save.tsx';

export default function NewArrivalPage() {
  const router = useRouter();
  const preset = useSearchParams().get('orderId') ?? '';
  const mayWrite = useMe().permissions.includes('inward:write');
  const create = useApiMutation(createGoodsReceipt, { invalidates: [listGoodsReceipts] });
  const back = <p><Link href="/purchases/receipts">{t('inward.back')}</Link></p>;
  if (!mayWrite) return <MayNotSave action={back} />;
  return (
    <>
      <h1 id="new-arrival">{t('inward.form.new.title')}</h1>
      <ArrivalForm labelledBy="new-arrival" initial={NEW_ARRIVAL} submit={t('inward.form.save')} preset={preset}
        onSubmit={async (v) => {
          const { id } = await create.submit(v);
          later(t('inward.form.saved'));
          router.push(`/purchases/receipts/${id}`);
        }} />
    </>
  );
}
