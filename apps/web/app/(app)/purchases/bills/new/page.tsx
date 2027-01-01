'use client';
// A new purchase bill (RAD-143 on RAD-138's createPurchaseBill): saved as a draft, then posted from its page. "Create bill" on an
// order or a receipt (RAD-226) arrives with ?orderId= (and ?receiptId=): the form starts with the order's supplier and one goods line
// for each receipt line the server says still has accepted goods to bill (`toBill`), at the PO's rate; the server checks quantity and
// price when it posts. With ?receiptId= only that receipt's lines come in.
import { createPurchaseBill, getPurchaseOrder, listPurchaseBills } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { later } from '../../../../../components/ui/live-region.tsx';
import { Missing } from '../../../../../components/ui/record/record.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { asWritten } from '../../../admin/decimal.ts';
import { priceText } from '../../cost-text.ts';
import { NeedsCost } from '../../shared.tsx';
import { BillForm } from '../bill-form.tsx';
import { blankBill, type BillInput } from '../bill-values.ts';
import { placeTexts, sectionsLeftOut } from '../../../sales/text-rows.tsx';
import { MaySave } from '../../../may-save.tsx';

export default function NewPurchaseBillPage() {
  const router = useRouter();
  const params = useSearchParams();
  const [orderId, receiptId] = [params.get('orderId') ?? '', params.get('receiptId')];
  const create = useApiMutation(createPurchaseBill, { invalidates: [listPurchaseBills] });
  const order = useApiQuery(getPurchaseOrder, { id: orderId }, { enabled: orderId !== '' });
  const po = order.data;
  const back = <p><Link href="/purchases/bills">{t('purchases.bill.back')}</Link></p>;
  if (orderId !== '' && po === undefined && order.error !== null) return <Missing back={back} text={t('purchases.bill.fromOrder.failed')} error={order.error} retry={order.refetch} />;
  // The form reads its start once, so it waits for the order.
  if (orderId !== '' && po === undefined) return <>{back}<p>{t('loading')}</p></>;
  const goods = po === undefined ? [] : po.lines.flatMap((l) => l.toBill
    .filter((b) => receiptId === null || b.receiptId === receiptId)
    .map((b) => ({ lineNo: l.lineNo, row: { kind: 'goods' as const, label: `${l.name} (${l.sku}), ${po.number ?? ''}`, poLineId: l.id, receiptId: b.receiptId,
      receiptLineId: b.receiptLineId, qty: asWritten(b.qty), rate: priceText(l.rate) } })));
  // The PO's sections and notes go in front of the first of these lines that follows them on the PO, a section with none of its lines here left out (RAD-228); the person keeps, edits or drops them.
  const carried = placeTexts(goods.map((g) => g.lineNo), po?.texts ?? []);
  const left = sectionsLeftOut(po?.texts ?? [], carried);
  const at = (k: number): BillInput['lines'] => carried.filter((x) => x.afterLine === k).map((x) => ({ kind: x.kind, text: x.text }));
  const lines: BillInput['lines'] = [...at(0), ...goods.flatMap((g, k) => [g.row, ...at(k + 1)])];
  if (po !== undefined && goods.length === 0) return <>{back}<h1>{t('purchases.bill.new.title')}</h1><p className="admin-notice">{t('purchases.bill.fromOrder.none')}</p></>;
  return (
    <MaySave by={createPurchaseBill}>
      <h1 id="new-bill">{t('purchases.bill.new.title')}</h1>
      {left === 0 ? null : <p className="admin-notice">{t(left === 1 ? 'sales.texts.leftOut.one' : 'sales.texts.leftOut.many', { n: String(left) })}</p>}
      <NeedsCost><BillForm labelledBy="new-bill" initial={{ ...blankBill(), ...(po === undefined ? {} : { supplierId: po.supplierId }), lines }}
        {...(po === undefined ? {} : { supplier: { id: po.supplierId, name: po.supplierName } })} submit={t('purchases.bill.saveDraft')}
        onSubmit={async (v) => {
          const r = await create.submit(v);
          later(t('purchases.bill.saved'));
          router.push(`/purchases/bills/${r.id}`);
        }} /></NeedsCost>
    </MaySave>
  );
}
