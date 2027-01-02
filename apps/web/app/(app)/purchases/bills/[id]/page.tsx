'use client';
// One purchase bill (RAD-143 on RAD-138's contracts), in the record layout: the supplier's invoice it records, its match view
// against the POs and receipts, and the amounts the server worked out. A draft is posted (at once within the tolerance, else it
// waits for someone else's approval under bills:approve) or deleted; a posted one is cancelled by its mirror, dated, with a
// reason. bills:write does all of it; the server says whether it still may.
import { dec, formatDate, indiaDate, isMasked, type PURCHASE_BILL_STATUSES, reason as reasonString, dateString, stateName } from '@radcore/lib-common';
import { purchaseBillFiles } from '@radcore/lib-platform/contract';
import { cancelPurchaseBill, deletePurchaseBill, getPurchaseBill, listPurchaseBills, postPurchaseBill, purchaseBillApproval } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { TextAreaField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { DownloadButton } from '../../../../../lib/files/download-button.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { FormView } from '../../../../../components/ui/record/form-view.tsx';
import { Missing, RelatedRecords, StatusBar } from '../../../../../components/ui/record/record.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';
import { useCrumb } from '../../../../../components/shell/crumb.ts';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { AmountsSummary, useNoteStop } from '../../../sales/shared.tsx';
import { PURCHASE_MESSAGES, showCost, Stale, toHeading } from '../../shared.tsx';
import { billNumberText, billSteps, MatchView } from '../bill-shared.tsx';
import { useBillPayment } from '../../../sales/invoices/register-payment.tsx';
import { JournalButton, PaymentBadge } from '../../../payment-status.tsx';

type Dialogs = 'post' | 'delete' | 'cancel' | null;
const cancelSchema = z.object({ businessDate: dateString(), reason: reasonString() });

export default function PurchaseBillPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { permissions } = useMe();
  const mayWrite = permissions.includes('bills:write');
  // Entering and posting a bill set its prices, so they need cost:read (RAD-232).
  const sees = permissions.includes('cost:read');
  const q = useApiQuery(getPurchaseBill, { id });
  const again = [getPurchaseBill, listPurchaseBills, purchaseBillApproval.listPending];
  const post = useApiMutation(postPurchaseBill, { invalidates: again });
  const cancel = useApiMutation(cancelPurchaseBill, { invalidates: again });
  const remove = useApiMutation(deletePurchaseBill, { invalidates: [listPurchaseBills, purchaseBillApproval.listPending] });
  const [dialog, show] = useState<Dialogs>(null);
  // The status a step was taken at: while the page still reads it and its last refresh failed, its steps stay away.
  // What a step answered (status and number): until a read shows it, the page says it, and a failed refresh brings no step back.
  const [took, setTook] = useState<{ from: string; status: (typeof PURCHASE_BILL_STATUSES)[number]; number: string | null; awaiting: boolean } | null>(null);
  const read = q.data;
  useCrumb(read === undefined ? null : read.number ?? t('sales.draft'));
  const payment = useBillPayment(read, q);
  // A failed background refresh keeps what's loaded, so an open dialog keeps what's typed.
  const noRate = useNoteStop(read?.amounts.note ?? null);
  const setDialog = (which: Dialogs) => { if (which !== 'post' || !noRate.stop()) show(which); };
  if (read === undefined && q.error !== null) return <Missing back={<p><Link href="/purchases/bills">{t('purchases.bill.back')}</Link></p>} text={t('purchases.bill.missing')} error={q.error} retry={q.refetch} />;
  if (read === undefined) return <p>{t('loading')}</p>;
  const held = took?.from === read.status && q.error !== null;
  const b = held ? { ...read, status: took.status, number: took.number ?? read.number, awaitingApproval: took.awaiting } : read;
  const shut = (isOpen: boolean) => { if (!isOpen) setDialog(null); };
  const draft = b.status === 'draft';
  // What posting will do, when the page can tell: a job worker's charge whose receipt is unseen can't be judged (null).
  const past = b.chargesOverTolerance || b.lines.some((l) => l.kind !== 'charge' && l.overTolerance === true);
  const unjudged = !past && b.lines.some((l) => l.kind !== 'charge' && l.overTolerance === null);
  const after = <T,>(r: T, status: (typeof PURCHASE_BILL_STATUSES)[number], number: string | null = null, awaiting = false): T => { setTook({ from: read.status, status, number, awaiting }); toHeading(); return r; };
  return (
    <>
      {payment.dialog}
      {noRate.alert}
      <FormView
        actions={(
          <>
            {mayWrite && sees && !held && draft ? <Link className="kit-button" href={`/purchases/bills/${id}/edit`}>{t('purchases.edit')}</Link> : null}
            {draft ? null : <JournalButton table="purchase_bills" id={id} />}
            {mayWrite && sees && !held && draft && !b.awaitingApproval
              ? <button type="button" className={b.fileId === null ? 'kit-button' : 'kit-button kit-button-primary'} onClick={() => setDialog('post')}>{t('purchases.bill.post')}</button> : null}
            {mayWrite && sees && !held && draft && !b.awaitingApproval && b.fileId === null
              ? <Link className="kit-button kit-button-primary" href={`/purchases/bills/${id}/edit#attach`}>{t('purchases.bill.attach')}</Link> : null}
            {held ? <Stale refetch={q.refetch} /> : payment.button}
          </>
        )}
        more={[
          mayWrite && !held && draft ? { label: t('purchases.delete'), onSelect: () => setDialog('delete') } : null,
          mayWrite && !held && b.status === 'posted' ? { label: t('purchases.bill.cancel'), onSelect: () => setDialog('cancel') } : null,
        ].filter((x) => x !== null)}
        badge={t(`purchases.bill.status.${b.status}` as MessageKey)}
        linked={<RelatedRecords label={t('sales.related')} links={[
          ...b.orders.map((o) => ({ label: t('purchases.bill.related.order', { number: o.number }), href: `/purchases/orders/${o.id}` })),
          ...b.receipts.map((r) => ({ label: t('purchases.bill.related.receipt', { number: r.number }), href: `/purchases/receipts/${r.id}` })),
          ...b.payments.map((p) => ({ label: t('purchases.bill.related.payment', { number: p.number }), href: `/accounts/payments/${p.id}` })),
        ]} />}
        status={<StatusBar label={t('purchases.status.step')} steps={billSteps(b.status)} current={b.status} />}
        title={b.number === null ? t('purchases.bill.title.draft', { invoice: b.supplierInvoiceNumber }) : t('purchases.bill.title', { number: b.number })}
        fields={(
          <>
            {sees ? null : <p className="admin-notice">{t('purchases.costHidden')}</p>}
            {b.paymentStatus === null ? null : <p><PaymentBadge status={b.paymentStatus} /></p>}
            {b.awaitingApproval ? <p className="admin-notice">{t('purchases.bill.awaiting')}</p> : null}
            {draft && b.fileId === null ? <p className="admin-notice">{t('purchases.bill.noFile')}</p> : null}
            <dl className="admin-facts" aria-label={t('purchases.bill.facts')}>
              <dt>{t('purchases.order.supplier')}</dt><dd>{b.supplierName}</dd>
              <dt>{t('purchases.bill.supplierGstin')}</dt><dd>{b.supplierGstin ?? t('purchases.bill.unregistered')}</dd>
              <dt>{t('purchases.bill.supplierInvoice')}</dt><dd>{b.supplierInvoiceNumber}, <span className="kit-date">{formatDate(b.supplierInvoiceDate)}</span></dd>
              <dt>{t('purchases.bill.date')}</dt><dd>{formatDate(b.businessDate)}</dd>
              <dt>{t('purchases.bill.statedTotal')}</dt><dd>{draft && !isMasked(b.statedTotal) && dec(b.statedTotal).isZero() && (b.amounts.total === null || isMasked(b.amounts.total) || dec(b.amounts.total).gt(0)) ? t('purchases.bill.statedTotal.none') : showCost(b.statedTotal)}</dd>
              {b.amounts.total === null ? null : <><dt>{t('purchases.bill.workedTotal')}</dt><dd>{showCost(b.amounts.total)}</dd></>}
              {b.amounts.total === null || (!isMasked(b.tds) && !dec(b.tds).gt(0)) ? null : <><dt>{t('purchases.bill.tdsHeld')}</dt><dd>{showCost(b.tds)}</dd></>}
              {payment.due === null ? null : <><dt>{t('sales.invoice.due')}</dt><dd>{showCost(payment.due)}</dd></>}
              {b.amounts.placeOfSupply === null ? null
                : <><dt>{t('sales.amounts.placeOfSupply')}</dt><dd>{stateName(b.amounts.placeOfSupply) ?? b.amounts.placeOfSupply}</dd></>}
              <dt>{t('purchases.bill.file')}</dt><dd>{b.fileId === null ? t('purchases.bill.file.none')
                : sees ? <DownloadButton files={purchaseBillFiles} id={b.fileId} label={t('purchases.bill.file.download')} failed={t('purchases.bill.file.failed')} />
                // Their bill prints every price, so it isn't offered to someone the prices are hidden from (RAD-232).
                : t('purchases.bill.file.attached')}</dd>
              <dt>{t('purchases.order.notes')}</dt><dd>{b.notes ?? t('purchases.order.noNotes')}</dd>
              {b.cancelReason === null ? null : <><dt>{t('purchases.bill.cancelReason')}</dt><dd>{b.cancelReason}</dd></>}
            </dl>
          </>
        )}
        tabsLabel={t(b.lines.some((l) => l.kind === 'goods') ? 'purchases.bill.match' : 'purchases.bill.tab')}
        tabs={[{ key: 'match', label: t('purchases.bill.tab'), content: (
          <>
            <MatchView bill={b} />
            <AmountsSummary number={billNumberText(b.number)} amounts={b.amounts} />
          </>
        ) }]} />

      <ConfirmDialog open={dialog === 'post'} onOpenChange={shut} messages={PURCHASE_MESSAGES} title={t('purchases.bill.post.title')}
        body={t(b.fileId === null ? 'purchases.bill.post.noFile' : past ? 'purchases.bill.post.past' : unjudged ? 'purchases.bill.post.body' : 'purchases.bill.post.within')} action={t('purchases.bill.post')} done={t('purchases.bill.sentForApproval')}
        onConfirm={async () => {
          const r = await post.submit({ id });
          after(r, r.status === 'posted' ? 'posted' : 'draft', r.number, r.status !== 'posted');
          return r.status === 'posted' && r.number !== null ? t('purchases.bill.posted', { number: r.number }) : t('purchases.bill.sentForApproval');
        }} />
      <ConfirmDialog open={dialog === 'delete'} onOpenChange={shut} messages={PURCHASE_MESSAGES} title={t('purchases.bill.delete.title')}
        body={t('purchases.bill.delete.body')} action={t('purchases.delete')} keep done={t('purchases.deleted')}
        onConfirm={async () => { await remove.submit({ id }); router.push('/purchases/bills'); }} />
      <FormDialog open={dialog === 'cancel'} onOpenChange={shut} title={t('purchases.bill.cancel.title')}
        description={t('purchases.bill.cancel.body')} schema={cancelSchema} defaultValues={{ businessDate: indiaDate(new Date()), reason: '' }}
        messages={PURCHASE_MESSAGES} keep cancel={t('kit.reason.keep')} action={t('purchases.bill.cancel')}
        onSubmit={async (v) => { after(await cancel.submit({ id, ...v }), 'cancelled'); setDialog(null); later(t('purchases.bill.cancelled')); }}>
        <TextField name="businessDate" label={t('purchases.bill.cancel.date')} type="date" />
        <TextAreaField name="reason" label={t('admin.reason')} />
      </FormDialog>
    </>
  );
}
