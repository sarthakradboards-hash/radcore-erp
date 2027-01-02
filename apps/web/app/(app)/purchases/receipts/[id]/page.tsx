'use client';
// One goods receipt (RAD-143 on RAD-137's contracts), in the record layout: where it is (the status bar), the purchase order it is
// against (a related-record button), its facts and its lines with what QC wrote. A draft is changed or deleted (inward:write) or
// inspected and posted (inward:qc, on its own page); a posted receipt is cancelled with a date and a reason under inward:qc, while
// nothing on it is billed, returned or moved on. The value is the server's, never added up here.
import { dateString, dec, formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { cancelGoodsReceipt, deleteGoodsReceipt, getGoodsReceipt, listGoodsReceipts, listPurchaseBills } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { TextAreaField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { FormView } from '../../../../../components/ui/record/form-view.tsx';
import { Missing, RelatedRecords, StatusBar } from '../../../../../components/ui/record/record.tsx';
import { useApiList, useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';
import { useCrumb } from '../../../../../components/shell/crumb.ts';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { Stale, toHeading } from '../../shared.tsx';
import { RECEIPT_MESSAGES, ReceiptLines, receiptNumber, receiptSteps } from '../shared.tsx';

const cancelSchema = z.object({ businessDate: dateString(), reason: cancelGoodsReceipt.input.shape.reason });
type Dialogs = 'cancel' | 'delete' | null;

export default function ReceiptPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  // QC was just saved (the number it got is in the address): until a read shows the receipt posted, the page says so and no step comes back.
  const validated = useSearchParams().get('validated');
  const { permissions } = useMe();
  const mayWrite = permissions.includes('inward:write');
  const mayQc = permissions.includes('inward:qc');
  const q = useApiQuery(getGoodsReceipt, { id });
  const cancel = useApiMutation(cancelGoodsReceipt, { invalidates: [getGoodsReceipt, listGoodsReceipts] });
  // A deleted record is gone: refetching it would be a 404, so only the list is refreshed.
  const remove = useApiMutation(deleteGoodsReceipt, { invalidates: [listGoodsReceipts] });
  const [dialog, setDialog] = useState<Dialogs>(null);
  const bills = useApiList(listPurchaseBills, { filter: { receiptId: id } }, { enabled: permissions.includes('purchasing:read') });
  // Cancelled here: until a read shows it, the page says so, and a failed refresh brings no step back.
  const [cancelledFrom, setCancelledFrom] = useState<string | null>(null);
  const read = q.data;
  useCrumb(read === undefined ? null : read.number ?? t('sales.draft'));
  const loaded = read !== undefined;
  // Validate arrives from another address: once the receipt is here, the heading takes focus, as after every other step.
  useEffect(() => { if (validated !== null && loaded) toHeading(); }, [validated, loaded]);

  if (read === undefined && q.error !== null) return <Missing back={<p><Link href="/purchases/receipts">{t('inward.back')}</Link></p>} text={t('inward.missing')} error={q.error} retry={q.refetch} />;
  if (read === undefined) return <p>{t('loading')}</p>;
  // The address is only believed while the refresh has failed: otherwise the read is the truth, whatever the address says.
  const heldPosted = validated !== null && read.status === 'draft' && q.error !== null;
  const heldCancelled = cancelledFrom === read.status && q.error !== null;
  const held = heldPosted || heldCancelled;
  const receipt = heldCancelled ? { ...read, status: 'cancelled' as const }
    : heldPosted ? { ...read, status: 'posted' as const, number: validated === '' ? read.number : validated } : read;
  const open = (which: Exclude<Dialogs, null>) => () => setDialog(which);
  const shut = (isOpen: boolean) => { if (!isOpen) setDialog(null); };

  return (
    <>
      <FormView
        actions={(
          <>
            {held ? <Stale refetch={q.refetch} /> : null}
            {mayWrite && receipt.status === 'draft' ? <Link className="kit-button" href={`/purchases/receipts/${id}/edit`}>{t('inward.edit')}</Link> : null}
            {mayQc && receipt.status === 'draft' ? (
              <Link className="kit-button kit-button-primary" href={`/purchases/receipts/${id}/qc`}>{t('inward.qc')}</Link>
            ) : null}
            {!held && receipt.status === 'posted' && permissions.includes('bills:write') && permissions.includes('cost:read') ? (
              <Link className="kit-button kit-button-primary" href={`/purchases/bills/new?orderId=${receipt.orderId}&receiptId=${id}`}>{t('purchases.order.createBill')}</Link>
            ) : null}
            {!held && receipt.status === 'posted' && permissions.includes('supplier_returns:write') && receipt.lines.some((l) => l.rejected !== null && dec(l.rejected).gt(0)) ? (
              <Link className="kit-button" href={`/purchases/returns/new?receiptId=${id}`}>{t('inward.rec.return')}</Link>
            ) : null}
          </>
        )}
        more={[
          mayWrite && receipt.status === 'draft' ? { label: t('inward.delete'), onSelect: open('delete') } : null,
          !held && mayQc && receipt.status === 'posted' ? { label: t('inward.cancel'), onSelect: open('cancel') } : null,
        ].filter((x) => x !== null)}
        badge={t(`inward.status.${receipt.status}` as MessageKey)}
        status={<StatusBar label={t('inward.status.step')} steps={receiptSteps(receipt.status)} current={receipt.status} />}
        linked={<RelatedRecords label={t('inward.rec.related')} links={[
          // No number: an order this person may not read, so no link to it.
          ...(receipt.orderNumber === null ? [] : [{ label: `${t('inward.rec.order')}: ${receipt.orderNumber}`, href: `/purchases/orders/${receipt.orderId}` }]),
          ...bills.items.map((b) => ({ href: `/purchases/bills/${b.id}`, label: b.status === 'cancelled' ? t('inward.rec.bill.cancelled', { number: b.number ?? '' })
            : b.number === null ? t('inward.rec.bill.draft') : t('inward.rec.bill', { number: b.number }) }))]} />}
        title={receipt.number === null ? t('inward.title.draft') : t('inward.title.number', { number: receipt.number })}
        fields={(
          <dl className="admin-facts" aria-label={t('inward.rec.facts')}>
            <dt>{t('inward.rec.supplier')}</dt><dd>{receipt.supplierName}</dd>
            <dt>{t('inward.rec.date')}</dt><dd>{formatDate(receipt.businessDate)}</dd>
            <dt>{t('inward.rec.place')}</dt><dd>{receipt.locationName}</dd>
            <dt>{t('inward.rec.rejects')}</dt><dd>{receipt.rejectsLocationName ?? t('inward.rec.none')}</dd>
            <dt>{t('inward.rec.supplierRef')}</dt><dd>{receipt.supplierRef ?? t('inward.rec.none')}</dd>
            <dt>{t('inward.rec.notes')}</dt><dd>{receipt.notes ?? t('inward.rec.none')}</dd>
            {typeof receipt.value !== 'string' ? null : <><dt>{t('inward.rec.value')}</dt><dd>{formatMoney(receipt.value)}</dd></>}
          </dl>
        )}
        tabsLabel={t('inward.lines')}
        tabs={[{ key: 'lines', label: t('inward.lines'), content: (
          <ReceiptLines caption={receipt.number === null ? t('inward.lines') : t('inward.lines.of', { number: receipt.number })} lines={receipt.lines} />
        ) }]} />

      <ConfirmDialog open={dialog === 'delete'} onOpenChange={shut} messages={RECEIPT_MESSAGES} title={t('inward.delete.title')}
        body={t('inward.delete.body')} action={t('inward.delete')} keep done={t('inward.deleted')}
        onConfirm={async () => { await remove.submit({ id }); router.push('/purchases/receipts'); }} />

      <FormDialog open={dialog === 'cancel'} onOpenChange={shut} title={t('inward.cancel.title', { number: receiptNumber(receipt.number) })}
        description={t('inward.cancel.body')} schema={cancelSchema} defaultValues={{ businessDate: indiaDate(new Date()), reason: '' }}
        messages={RECEIPT_MESSAGES} keep cancel={t('inward.cancel.keep')} action={t('inward.cancel')}
        onSubmit={async (v) => { await cancel.submit({ id, ...v }); setCancelledFrom(read.status); toHeading(); setDialog(null); later(t('inward.cancelled')); }}>
        <TextField name="businessDate" label={t('inward.cancel.date')} type="date" />
        <TextAreaField name="reason" label={t('inward.cancel.reason')} />
      </FormDialog>
    </>
  );
}
