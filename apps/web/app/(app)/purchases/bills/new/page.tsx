'use client';
// A new purchase bill (RAD-143 on RAD-138's createPurchaseBill): saved as a draft, then posted from its page. "Create bill" on an
// order or a receipt (RAD-226) arrives with ?orderId=: the form starts with the order's supplier and its lines at the PO rates and
// the quantities received, against the order's newest posted receipt; the server checks quantity and price when it posts.
import { dec } from '@radcore/lib-common';
import { createPurchaseBill, getPurchaseOrder, listGoodsReceipts, listPurchaseBills } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiList, useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { asPrice, asWritten } from '../../../admin/decimal.ts';
import { BillForm } from '../bill-form.tsx';
import { blankBill } from '../bill-values.ts';

export default function NewPurchaseBillPage() {
  const router = useRouter();
  const orderId = useSearchParams().get('orderId') ?? '';
  const create = useApiMutation(createPurchaseBill, { invalidates: [listPurchaseBills] });
  const order = useApiQuery(getPurchaseOrder, { id: orderId }, { enabled: orderId !== '' });
  const receipts = useApiList(listGoodsReceipts, { filter: { orderId, status: 'posted' } }, { limit: 1, enabled: orderId !== '' });
  const po = order.data;
  const back = <p><Link href="/purchases/bills">{t('purchases.bill.back')}</Link></p>;
  // The form reads its start once, so it waits for the order and its receipt.
  if (orderId !== '' && order.error === null && (po === undefined || receipts.isPending)) return <>{back}<p>{t('loading')}</p></>;
  const receiptId = receipts.items[0]?.id ?? '';
  const initial = po === undefined ? blankBill() : {
    ...blankBill(), supplierId: po.supplierId,
    lines: po.lines.filter((l) => dec(l.received).gt(0)).map((l) => ({ kind: 'goods' as const, label: `${l.name} (${l.sku}), ${po.number ?? ''}`,
      poLineId: l.id, receiptId, receiptLineId: '', qty: asWritten(l.received), rate: asPrice(l.rate) })),
  };
  return (
    <>
      {back}
      <h1 id="new-bill">{t('purchases.bill.new.title')}</h1>
      <BillForm labelledBy="new-bill" initial={initial} {...(po === undefined ? {} : { supplier: { id: po.supplierId, name: po.supplierName } })}
        submit={t('purchases.bill.saveDraft')}
        onSubmit={async (v) => {
          const r = await create.submit(v);
          later(t('purchases.bill.saved'));
          router.push(`/purchases/bills/${r.id}`);
        }} />
    </>
  );
}
