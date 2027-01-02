'use client';
// One delivery (RAD-125 on RAD-112's contracts), in the record layout: where it is (the status bar), the order it goes
// against and the returns taken against it (related-record buttons), its facts and its lines with what posting wrote. A
// draft is posted (the credit check runs again; when it finds issues the dialog names them and offers an override request,
// which someone with sales:override decides) or deleted; a posted delivery is cancelled with a date and a reason under
// deliveries:cancel, while nothing on it is invoiced or taken back. Its form waits for the stock-by-batch read.
import { dateString, formatDate, indiaDate } from '@radcore/lib-common';
import {
  cancelDelivery, countDeliveryReturns, deleteDelivery, getDelivery, getOrder, listDeliveries, listInvoices, listToInvoice, listDeliveryReturns, postDelivery, printChallan, requestDeliveryOverride,
} from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { TextAreaField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { FormView } from '../../../../../components/ui/record/form-view.tsx';
import { CountCards, Missing, RelatedRecords, StatusBar } from '../../../../../components/ui/record/record.tsx';
import { useApiList, useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';
import { Balance } from '../../quick-bill/balance.tsx';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { OverrideConfirm } from '../../override-confirm.tsx';
import { AmountsNote, SALES_MESSAGES } from '../../shared.tsx';
import { deliverySteps } from '../../status.ts';
import { CreateInvoice, useToInvoice } from '../../orders/create-invoice.tsx';
import { CourierSection } from '../courier.tsx';
import { Corrections, SwapSerial } from './swap-serial.tsx';
import { DELIVERY_CANCEL_MESSAGES, DELIVERY_MESSAGES, DocumentLines, PlaceName } from '../shared.tsx';
import { PrintButtons } from '../../print-buttons.tsx';
import { ShipFact } from '../../ship-to.tsx';
import { useCrumb } from '../../../../../components/shell/crumb.ts';

const cancelSchema = z.object({ businessDate: dateString(), reason: cancelDelivery.input.shape.reason });
type Dialogs = 'post' | 'cancel' | 'delete' | 'swap' | null;

export default function DeliveryPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { permissions, user } = useMe();
  const mayWrite = permissions.includes('deliveries:write');
  const mayCancel = permissions.includes('deliveries:cancel');
  const q = useApiQuery(getDelivery, { id });
  const returns = useApiList(listDeliveryReturns, { filter: { deliveryId: id } });
  const billed = useApiList(listInvoices, { filter: { deliveryId: id } });
  // The count comes from the server's own count, never from adding up the page of links above (RC-176).
  const counts = useApiQuery(countDeliveryReturns, { deliveryId: id });
  const again = [getDelivery, listDeliveries, getOrder, listToInvoice];
  const post = useApiMutation(postDelivery, { invalidates: again });
  const override = useApiMutation(requestDeliveryOverride, { invalidates: again });
  const cancel = useApiMutation(cancelDelivery, { invalidates: again });
  // A deleted record is gone: refetching it would be a 404, so only the list is refreshed.
  const remove = useApiMutation(deleteDelivery, { invalidates: [listDeliveries] });
  const [dialog, setDialog] = useState<Dialogs>(null);
  const delivery = q.data;
  useCrumb(delivery === undefined ? null : delivery.number ?? t('sales.draft'));
  // A new invoice carries the order's sections and notes, so the button waits for the order.
  const order = useApiQuery(getOrder, { id: delivery?.orderId ?? id },
    { enabled: delivery?.status === 'posted' && permissions.includes('invoices:write') && permissions.includes('sales:read') });

  const due = useToInvoice(delivery?.partyId ?? '', order.data !== undefined && delivery?.status === 'posted' ? [id] : []);

  if (q.error !== null) return <Missing back={<p><Link href="/sales/deliveries">{t('sales.back')}</Link></p>} text={t('sales.missing')} error={q.error} retry={q.refetch} />;
  if (delivery === undefined) return <p>{t('loading')}</p>;
  const open = (which: Exclude<Dialogs, null>) => () => setDialog(which);
  const shut = (isOpen: boolean) => { if (!isOpen) setDialog(null); };
  const taken = returns.items;
  // A serial is corrected only once the sale is invoiced; before that the delivery is cancelled and made again.
  const maySwap = mayWrite && delivery.status === 'posted' && billed.items.some((i) => i.status === 'posted')
    && delivery.lines.some((l) => l.serials.length > 0);

  return (
    <>
      <FormView
        actions={(
          <>
            {delivery.status !== 'draft' ? <PrintButtons contract={printChallan} id={id} /> : null}
            {mayWrite && delivery.status === 'draft' ? (
              <>
                <Link className="kit-button" href={`/sales/deliveries/${id}/edit`}>{t('sales.delivery.edit')}</Link>
                <button type="button" className="kit-button kit-button-primary" onClick={open('post')}>{t('sales.delivery.post')}</button>
              </>
            ) : null}
            {order.data === undefined || delivery.status !== 'posted' ? null
              : <CreateInvoice partyId={delivery.partyId} texts={order.data.texts} deliveryIds={[id]} />}
            {order.error === null || order.data !== undefined || delivery.status !== 'posted' ? null : <p role="alert" className="kit-form-alert">{t('sales.delivery.noOrder')}</p>}
          </>
        )}
        more={[
          mayWrite && delivery.status === 'draft' ? { label: t('sales.delete'), onSelect: open('delete') } : null,
          mayWrite && delivery.status === 'posted' ? { label: t('sales.delivery.return'), href: `/sales/delivery-returns/new?deliveryId=${id}` } : null,
          maySwap ? { label: t('sales.swap.title'), onSelect: open('swap') } : null,
          mayCancel && delivery.status === 'posted' ? { label: t('sales.delivery.cancel'), onSelect: open('cancel') } : null,
        ].filter((x) => x !== null)}
        badge={t(`sales.delivery.status.${delivery.status}` as MessageKey)}
        status={(<>
          {/* Under the title, not beside it, and only while there is something to invoice. */}
          {due.length === 0 || !delivery.invoiceSameDay ? null : <p className="admin-notice">{delivery.businessDate === indiaDate(new Date()) ? t('sales.delivery.invoiceToday')
            : t(user.owner === true ? 'sales.delivery.invoiceDated' : 'sales.delivery.invoiceDated.ask', { date: formatDate(delivery.businessDate) })}</p>}
          <StatusBar label={t('sales.status.step')} steps={deliverySteps(delivery.status)} current={delivery.status} />
        </>)}
        linked={(
          <>
            <RelatedRecords label={t('sales.related')} links={[
              { label: t('sales.delivery.order'), href: `/sales/orders/${delivery.orderId}` },
              // A cancelled invoice stays linked, marked, so it isn't taken for the one that billed the delivery again.
              ...billed.items.map((i) => ({ label: t(i.status === 'cancelled' ? 'sales.delivery.related.invoice.cancelled' : 'sales.delivery.related.invoice',
                { number: i.number ?? t('sales.draft') }), href: `/sales/invoices/${i.id}` })),
              ...taken.map((r) => ({ label: `${t('sales.delivery.returns')}: ${r.number ?? t('sales.draft')}`, href: `/sales/delivery-returns/${r.id}` })),
            ]} />
            <CountCards label={t('sales.counts')} cards={[
              { label: t('sales.count.lines'), value: String(delivery.lines.length) },
              ...Object.entries(counts.data?.byStatus ?? {}).filter(([, n]) => n > 0)
                .map(([status, n]) => ({ label: `${t('sales.delivery.returns.count')}: ${t(`sales.return.status.${status as 'draft'}`)}`, value: String(n) })),
            ]} />
          </>
        )}
        title={delivery.number === null ? t('sales.delivery.title.draft') : t('sales.delivery.title', { number: delivery.number })}
        fields={(<>
          {delivery.gstNote === null ? null : <AmountsNote text={delivery.gstNote} />}
          <dl className="admin-facts" aria-label={t('sales.facts')}>
            <dt>{t('sales.party')}</dt><dd>{delivery.partyName}</dd>
            <dt>{t('sales.date')}</dt><dd>{formatDate(delivery.businessDate)}</dd>
            <dt>{t('sales.delivery.place')}</dt><dd><PlaceName id={delivery.locationId} /></dd>
            <ShipFact shipTo={delivery.shipTo} />
            <dt>{t('sales.notes')}</dt><dd>{delivery.notes ?? t('sales.noNotes')}</dd>
            {delivery.approvedBy === null ? null : <><dt>{t('sales.approvedBy')}</dt><dd><Link href={`/sales/orders/${delivery.approvedBy.id}`}>{delivery.approvedBy.number}</Link></dd></>}
          </dl>
        </>)}
        tabsLabel={t('sales.lines')}
        tabs={[{ key: 'lines', label: t('sales.lines'), content: (
          <>
            <DocumentLines caption={delivery.number === null ? t('sales.lines') : t('sales.lines.of', { number: delivery.number })} lines={delivery.lines} />
            <Corrections swaps={delivery.swaps} mayApprove={permissions.includes('stock:approve')} />
            <CourierSection id={id} number={delivery.number} courier={delivery.courier} status={delivery.status} mayWrite={mayWrite} handedOver={delivery.handedOver} />
          </>
        ) }]} />

      <SwapSerial id={id} lines={delivery.lines} open={dialog === 'swap'} onOpenChange={shut} />

      <OverrideConfirm waiting={delivery.waitingApproval} open={dialog === 'post'} onOpenChange={shut} title={t('sales.delivery.post.title')} body={t('sales.delivery.post.body')}
        action={t('sales.delivery.post')} messages={DELIVERY_MESSAGES} note={<Balance partyId={delivery.partyId} />} overrideBody={t('sales.delivery.override.body')} overrideAction={t('sales.delivery.override')}
        onConfirm={async () => t('sales.delivery.posted', { number: (await post.submit({ id })).number })}
        onAskOverride={async () => { await override.submit({ id }); return t('sales.delivery.overridden'); }} />

      <ConfirmDialog open={dialog === 'delete'} onOpenChange={shut} messages={SALES_MESSAGES} title={t('sales.delivery.delete.title')}
        body={t('sales.delivery.delete.body')} action={t('sales.delete')} keep done={t('sales.delivery.deleted')}
        onConfirm={async () => { await remove.submit({ id }); router.push('/sales/deliveries'); }} />

      <FormDialog open={dialog === 'cancel'} onOpenChange={shut} title={t('sales.delivery.cancel.title', { number: delivery.number ?? '' })}
        description={t('sales.delivery.cancel.body')} schema={cancelSchema} defaultValues={{ businessDate: indiaDate(new Date()), reason: '' }}
        messages={DELIVERY_CANCEL_MESSAGES} keep cancel={t('kit.reason.keep')} action={t('sales.delivery.cancel')}
        onSubmit={async (v) => { await cancel.submit({ id, ...v }); setDialog(null); later(t('sales.delivery.cancelled')); }}>
        <TextField name="businessDate" label={t('sales.delivery.cancel.date')} type="date" />
        <TextAreaField name="reason" label={t('sales.reason')} />
      </FormDialog>
    </>
  );
}
