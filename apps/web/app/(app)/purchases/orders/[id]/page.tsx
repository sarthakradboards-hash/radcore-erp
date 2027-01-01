'use client';
// One purchase order (RAD-143 on RAD-136's contracts), in the record layout: where it is (the status bar), its facts,
// lines and amounts, and what can be done next. A draft is edited, placed or deleted; placing within the placer's limit
// places it at once, above it asks for someone else's approval (the draft then waits, awaitingApproval). A placed PO's
// lines change, it's printed, closed short with a reason, or cancelled with one while nothing has come in.
// purchasing:write does all of it; the server says whether it still may.
import { dec, formatDate, formatMoment, type PURCHASE_ORDER_STATUSES, stateName } from '@radcore/lib-common';
import {
  cancelPurchaseOrder, closePurchaseOrder, deletePurchaseOrder, getPurchaseOrder, listGoodsReceipts, listPurchaseBills, listPurchaseOrders, placePurchaseOrder,
  printPurchaseOrder, purchaseOrderApproval,
} from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useState } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { ReasonDialog } from '../../../../../components/ui/dialog/reason-dialog.tsx';
import { FormView } from '../../../../../components/ui/record/form-view.tsx';
import { Missing, RelatedRecords, StatusBar } from '../../../../../components/ui/record/record.tsx';
import { useApiList, useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { useCrumb } from '../../../../../components/shell/crumb.ts';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { PrintButtons } from '../../../sales/print-buttons.tsx';
import { asWritten } from '../../../admin/decimal.ts';
import { AmountsSummary, useNoteStop } from '../../../sales/shared.tsx';
import { numberText, OrderLines, orderSteps, PURCHASE_MESSAGES, showCost, Stale, statusName, toHeading } from '../../shared.tsx';

type Dialogs = 'place' | 'delete' | 'close' | 'cancel' | null;

export default function PurchaseOrderPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { permissions } = useMe();
  const mayWrite = permissions.includes('purchasing:write');
  // Setting, changing and placing prices need cost:read too; closing, cancelling and deleting don't (RAD-232).
  const sees = permissions.includes('cost:read');
  const q = useApiQuery(getPurchaseOrder, { id });
  const again = [getPurchaseOrder, listPurchaseOrders, purchaseOrderApproval.listPending];
  const place = useApiMutation(placePurchaseOrder, { invalidates: again });
  const close = useApiMutation(closePurchaseOrder, { invalidates: again });
  const cancel = useApiMutation(cancelPurchaseOrder, { invalidates: again });
  // A deleted record is gone: refetching it would be a 404, so only the lists are refreshed (as the sales screens do).
  const remove = useApiMutation(deletePurchaseOrder, { invalidates: [listPurchaseOrders, purchaseOrderApproval.listPending] });
  const [dialog, setDialog] = useState<Dialogs>(null);
  // The status a step was taken at: while the page still reads it and its last refresh failed, its steps stay away.
  // What a step answered (status and number): until a read shows it, the page says it, and a failed refresh brings no step back.
  const [took, setTook] = useState<{ from: string; status: (typeof PURCHASE_ORDER_STATUSES)[number]; number: string | null; awaiting: boolean } | null>(null);
  const read = q.data;
  useCrumb(read === undefined ? null : read.number ?? t('sales.draft'));
  const receipts = useApiList(listGoodsReceipts, { filter: { orderId: id } });
  const bills = useApiList(listPurchaseBills, { filter: { orderId: id } });

  const noRate = useNoteStop(read?.amounts.note ?? null);
  if (read === undefined && q.error !== null) return <Missing back={<p><Link href="/purchases/orders">{t('purchases.back')}</Link></p>} text={t('purchases.missing')} error={q.error} retry={q.refetch} />;
  if (read === undefined) return <p>{t('loading')}</p>;
  const held = took?.from === read.status && q.error !== null;
  const po = held ? { ...read, status: took.status, number: took.number ?? read.number, awaitingApproval: took.awaiting } : read;
  const open = (which: Exclude<Dialogs, null>) => () => { if (which !== 'place' || !noRate.stop()) setDialog(which); };
  const shut = (isOpen: boolean) => { if (!isOpen) setDialog(null); };
  const editable = po.status === 'draft' || po.status === 'placed';
  const count = (n: number, more: boolean) => `${n}${more ? '+' : ''}`;
  const linked = [
    ...(receipts.items.length === 0 ? [] : [{ label: t('purchases.order.receipts', { count: count(receipts.items.length, receipts.hasNextPage) }), href: `/purchases/receipts?orderId=${id}` }]),
    ...(bills.items.length === 0 ? [] : [{ label: t('purchases.order.bills', { count: count(bills.items.length, bills.hasNextPage) }), href: `/purchases/bills?orderId=${id}` }]),
  ];
  const toReceive = po.lines.some((l) => dec(l.toReceive).gt(0));
  const toBill = po.lines.some((l) => l.toBill.length > 0);
  const receiving = !held && po.status === 'placed' && toReceive && permissions.includes('inward:write');
  const bill = !held && (po.status === 'placed' || po.status === 'closed') && permissions.includes('bills:write') && sees && toBill && po.currency === null ? `/purchases/bills/new?orderId=${id}` : null;
  // All of it is on an arrival nobody has checked: checking that is the next step.
  const unchecked = !held && po.status === 'placed' && !toReceive && bill === null && permissions.includes('inward:qc')
    ? receipts.items.find((r) => r.status === 'draft') : undefined;
  const after = <T,>(r: T, status: (typeof PURCHASE_ORDER_STATUSES)[number], number: string | null = null, awaiting = false): T => { setTook({ from: read.status, status, number, awaiting }); toHeading(); return r; };
  return (
    <>
      {noRate.alert}
      <FormView
        actions={(
          <>
            {mayWrite && editable && !held && sees && po.status === 'draft' ? <Link className="kit-button" href={`/purchases/orders/${id}/edit`}>{t('purchases.edit')}</Link> : null}
            {held ? <Stale refetch={q.refetch} /> : null}
            {po.status === 'draft' || !sees ? null : <PrintButtons contract={printPurchaseOrder} id={id} />}
            {bill !== null && !receiving ? <Link className="kit-button kit-button-primary" href={bill}>{t('purchases.order.createBill')}</Link> : null}
            {unchecked === undefined ? null : <Link className="kit-button kit-button-primary" href={`/purchases/receipts/${unchecked.id}/qc`}>{t('purchases.order.checkGoods')}</Link>}
            {receiving
              ? <Link className="kit-button kit-button-primary" href={`/purchases/receipts/new?orderId=${id}`}>{t('purchases.order.receive')}</Link> : null}
            {mayWrite && editable && !held && po.status === 'draft' && !po.awaitingApproval && sees
              ? <button type="button" className="kit-button kit-button-primary" onClick={open('place')}>{t('purchases.place')}</button> : null}
          </>
        )}
        more={[
          // Two print sizes are the plain buttons, so beside Receive the bill waits under More.
          bill !== null && receiving ? { label: t('purchases.order.createBill'), href: bill } : null,
          mayWrite && editable && !held && sees && po.status !== 'draft' ? { label: t('purchases.editLines'), href: `/purchases/orders/${id}/edit` } : null,
          mayWrite && editable && !held && po.status === 'draft' ? { label: t('purchases.delete'), onSelect: open('delete') } : null,
          mayWrite && editable && !held && po.status !== 'draft' ? { label: t('purchases.close'), onSelect: open('close') } : null,
          mayWrite && editable && !held ? { label: t('purchases.cancelOrder'), onSelect: open('cancel') } : null,
        ].filter((x) => x !== null)}
        badge={statusName(po.status)}
        status={<StatusBar label={t('purchases.status.step')} steps={orderSteps(po.status)} current={po.status} />}
        linked={linked.length === 0 ? undefined : <RelatedRecords label={t('purchases.related')} links={linked} />}
        title={po.number === null ? t('purchases.order.title.draft') : t('purchases.order.title', { number: po.number })}
        fields={(
          <>
            {sees ? null : <p className="admin-notice">{t('purchases.costHidden')}</p>}
            {po.awaitingApproval ? <p className="admin-notice">{t('purchases.order.awaiting')}</p> : null}
            {po.currency !== null && toBill ? <p className="admin-notice">{t('purchases.order.overseasNoBill')}</p> : null}
            {po.rejection === null || held ? null
              : <p className="admin-notice">{po.rejection.reason === null ? t('purchases.order.rejected.noReason', { when: formatMoment(po.rejection.at) })
                : t('purchases.order.rejected', { when: formatMoment(po.rejection.at), reason: po.rejection.reason })}</p>}
            <dl className="admin-facts" aria-label={t('purchases.order.facts')}>
              <dt>{t('purchases.order.supplier')}</dt><dd>{po.supplierName}</dd>
              <dt>{t('purchases.order.date')}</dt><dd>{formatDate(po.businessDate)}</dd>
              <dt>{t('purchases.order.expectedBy')}</dt><dd>{po.expectedBy === null ? t('purchases.none') : formatDate(po.expectedBy)}</dd>
              {po.amounts.placeOfSupply === null ? null
                : <><dt>{t('sales.amounts.placeOfSupply')}</dt><dd>{stateName(po.amounts.placeOfSupply) ?? po.amounts.placeOfSupply}</dd></>}
              {po.currency === null || po.fxRate === null ? null
                : <><dt>{t('purchases.order.currency')}</dt><dd>{t('purchases.order.rateOf', { currency: po.currency, rate: asWritten(po.fxRate) })}</dd></>}
              {po.approvedTotal === null ? null : <><dt>{t('purchases.order.approvedTotal')}</dt><dd>{showCost(po.approvedTotal)}</dd></>}
              <dt>{t('purchases.order.notes')}</dt><dd>{po.notes ?? t('purchases.order.noNotes')}</dd>
              {po.closedReason === null ? null : <><dt>{t('purchases.order.closedReason')}</dt><dd>{po.closedReason}</dd></>}
            </dl>
          </>
        )}
        tabsLabel={t('purchases.lines')}
        tabs={[{ key: 'lines', label: t('purchases.lines'), content: (
          <>
            <OrderLines number={po.number} lines={po.lines} texts={po.texts} currency={po.currency} />
            <AmountsSummary number={numberText(po.number)} amounts={po.amounts} />
          </>
        ) }]} />

      <ConfirmDialog open={dialog === 'place'} onOpenChange={shut} messages={PURCHASE_MESSAGES} title={t('purchases.place.title')}
        body={t('purchases.place.body')} action={t('purchases.place')} done={t('purchases.sentForApproval')}
        onConfirm={async () => {
          const r = await place.submit({ id });
          after(r, r.status === 'placed' ? 'placed' : 'draft', r.number, r.status !== 'placed');
          return r.status === 'placed' && r.number !== null ? t('purchases.placed', { number: r.number }) : t('purchases.sentForApproval');
        }} />
      <ConfirmDialog open={dialog === 'delete'} onOpenChange={shut} messages={PURCHASE_MESSAGES} title={t('purchases.delete.title')}
        body={t('purchases.delete.body')} action={t('purchases.delete')} keep done={t('purchases.deleted')}
        onConfirm={async () => { await remove.submit({ id }); router.push('/purchases/orders'); }} />
      <ReasonDialog open={dialog === 'close'} onOpenChange={shut} messages={PURCHASE_MESSAGES} title={t('purchases.close.title')}
        action={t('purchases.close')} done={t('purchases.closed')} onConfirm={async (reason) => after(await close.submit({ id, reason }), 'closed')} />
      <ReasonDialog open={dialog === 'cancel'} onOpenChange={shut} messages={PURCHASE_MESSAGES} title={t('purchases.cancel.title')}
        action={t('purchases.cancelOrder')} done={t('purchases.cancelled')} onConfirm={async (reason) => after(await cancel.submit({ id, reason }), 'cancelled')} />
    </>
  );
}
