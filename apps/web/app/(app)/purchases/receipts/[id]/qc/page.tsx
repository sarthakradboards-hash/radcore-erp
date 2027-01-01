'use client';
// QC for an arrival (RAD-143 on postGoodsReceipt, inward:qc): each line split into accepted and rejected, by batch and unit. Saving
// posts the receipt in one go. Only a draft is inspected.
import { PageState } from '../../../../../../components/ui/page-state.tsx';
import { Missing } from '../../../../../../components/ui/record/record.tsx';
import { getGoodsReceipt, listGoodsReceipts, postGoodsReceipt } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../../components/ui/page-router.ts';
import { useMe } from '../../../../../../components/shell/session-provider.tsx';
import { later } from '../../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { useCrumb } from '../../../../../../components/shell/crumb.ts';
import { QcForm } from '../../qc-form.tsx';
import { qcStart } from '../../qc-values.ts';

export default function QcPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const mayQc = useMe().permissions.includes('inward:qc');
  const q = useApiQuery(getGoodsReceipt, { id });
  const post = useApiMutation(postGoodsReceipt, { invalidates: [getGoodsReceipt, listGoodsReceipts] });
  const receipt = q.data;
  useCrumb(receipt === undefined ? null : receipt.number ?? t('sales.draft'));
  const back = <p><Link href={`/purchases/receipts/${id}`}>{t('inward.back.one')}</Link></p>;
  if (!mayQc) return <PageState title={t('state.noAccess')} action={back}><p>{t('inward.err.forbidden')}</p></PageState>;
  if (q.data === undefined && q.error !== null) return <Missing back={back} text={t('inward.missing')} error={q.error} retry={q.refetch} />;
  if (receipt === undefined) return <p>{t('loading')}</p>;
  if (receipt.status !== 'draft') return <>{back}<p role="alert" className="kit-form-alert">{t('inward.qc.err.draft')}</p></>;
  return (
    <>
      {back}
      <h1 id="qc-title">{t('inward.qc.title')}</h1>
      <p>{t('inward.qc.who')}</p>
      <QcForm labelledBy="qc-title" initial={qcStart(receipt.lines, receipt.rejectsLocationId)} rejectsName={receipt.rejectsLocationName}
        onSubmit={async (v) => {
          const { number } = await post.submit({ id, ...v });
          later(t('inward.qc.posted', { number }));
          router.push(`/purchases/receipts/${id}?validated=${encodeURIComponent(number ?? '')}`);
        }} />
    </>
  );
}
