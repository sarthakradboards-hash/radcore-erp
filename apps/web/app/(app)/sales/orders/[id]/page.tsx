'use client';
// One order, on the sales form (RAD-221, RAD-222): the status bar, the quote and deliveries it links to, its facts and
// lines with what is still to deliver and to invoice, and what can be done next. A draft is edited, confirmed or deleted; confirming runs the credit and
// price checks, and when they find issues the dialog names them and offers to ask for an override (someone else with
// sales:override decides). A confirmed order is closed (short, with a reason, while lines are undelivered) or cancelled
// (with a reason, before anything is delivered). sales:write does all of it; the server says whether it still may.
import { formatDate, formatMoney, stateName } from '@radcore/lib-common';
import {
  cancelOrder, closeOrder, confirmOrder, deleteOrder, getBooking, getOrder, listBookableOrders, listBookings, listDeliveries, listInvoices, listOrders, requestOrderOverride,
} from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { ReasonDialog } from '../../../../../components/ui/dialog/reason-dialog.tsx';
import { TextAreaField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { FormView } from '../../../../../components/ui/record/form-view.tsx';
import { Missing, RelatedRecords, StatusBar } from '../../../../../components/ui/record/record.tsx';
import { useApiList, useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { BuyerAddressHint } from '../../buyer-address-hint.tsx';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { OverrideConfirm } from '../../override-confirm.tsx';
import { orderWord } from '../../status-columns.tsx';
import { AmountsSummary, LinesTable, SALES_MESSAGES, useNoteStop } from '../../shared.tsx';
import { orderProgress, orderSteps } from '../../status.ts';
import { CreateInvoice } from '../create-invoice.tsx';
import { StockBadge } from '../../order-badges.tsx';
import { courierText } from '../../deliveries/courier.tsx';
import { useCrumb } from '../../../../../components/shell/crumb.ts';
import { ShipFact } from '../../ship-to.tsx';

// An empty reason box means none: the server asks for one only when lines are still undelivered.
const closeSchema = z.object({
  reason: z.string().trim().transform((s) => (s === '' ? undefined : s)).pipe(closeOrder.input.shape.reason),
});
type Dialogs = 'confirm' | 'close' | 'cancel' | 'delete' | null;

/** One booking's advance, as its own page reads it. */
function Advance({ id, number }: { id: string; number: string }) {
  const taken = useApiQuery(getBooking, { id }).data?.advance.taken;
  return taken === undefined ? null : <><dt>{t('sales.order.booking.advance', { number })}</dt><dd>{formatMoney(taken)}</dd></>;
}

export default function OrderPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { permissions } = useMe();
  const mayWrite = permissions.includes('sales:write');
  const mayDeliver = permissions.includes('deliveries:write');
  const q = useApiQuery(getOrder, { id });
  useCrumb(q.data === undefined ? null : q.data.number ?? t('sales.draft'));
  const again = [getOrder, listOrders];
  const confirm = useApiMutation(confirmOrder, { invalidates: again });
  const override = useApiMutation(requestOrderOverride, { invalidates: again });
  const close = useApiMutation(closeOrder, { invalidates: again });
  const cancel = useApiMutation(cancelOrder, { invalidates: again });
  // A deleted record is gone: refetching it would be a 404, so only the list is refreshed (e2e-2 on #278).
  const remove = useApiMutation(deleteOrder, { invalidates: [listOrders] });
  const [dialog, setDialog] = useState<Dialogs>(null);
  const order = q.data;
  const deliveries = useApiList(listDeliveries, { filter: { orderId: id } });

  const mayReadInvoices = permissions.includes('sales:read');
  const invoices = useApiList(listInvoices, { filter: { orderId: id } }, { enabled: mayReadInvoices });

  const mayBook = permissions.includes('bookings:write') && q.data?.status === 'confirmed';
  const bookable = useApiQuery(listBookableOrders, { filter: { orderId: id }, limit: 1 }, { enabled: mayBook });

  const bookings = useApiList(listBookings, { filter: { orderId: id } }, { enabled: permissions.includes('bookings:read') });

  const noRate = useNoteStop(order?.amounts.note ?? null);
  if (q.error !== null) return <Missing back={<p><Link href="/sales/orders">{t('sales.back')}</Link></p>} text={t('sales.missing')} error={q.error} retry={q.refetch} />;
  if (order === undefined) return <p>{t('loading')}</p>;
  const open = (which: Exclude<Dialogs, null>) => () => { if (which !== 'confirm' || !noRate.stop()) setDialog(which); };
  const shut = (isOpen: boolean) => { if (!isOpen) setDialog(null); };
  const progress = orderProgress(order.status, order.lines);
  const sold = order.status === 'confirmed' || order.status === 'closed';
  const live = deliveries.items.filter((d) => d.status !== 'cancelled');
  // The Delivery button opens the draft there is; with none and something left, it starts one.
  const start = mayDeliver && order.status === 'confirmed' && !deliveries.isPending && !live.some((d) => d.status === 'draft')
    && progress.lines.some((l) => l.toDeliver !== '0');
  const billed = invoices.items.length;
  const linked = [
    ...(order.quoteId === null ? [] : [{ label: t('sales.order.quote'), href: `/sales/quotes/${order.quoteId}` }]),
    ...live.map((d) => ({ label: d.number === null ? t('sales.order.delivery.draft') : t('sales.order.delivery.of', { number: d.number }), href: `/sales/deliveries/${d.id}` })),
    ...bookings.items.map((b) => ({ label: t(b.status === 'cancelled' ? 'sales.order.booking.cancelled' : 'sales.order.booking', { number: b.number ?? '' }), href: `/sales/bookings/${b.id}` })),
    ...(billed === 0 ? [] : [{ label: t('sales.order.invoices', { count: `${billed}${invoices.hasNextPage ? '+' : ''}` }), href: `/sales/invoices?orderId=${id}` }]),
  ];
  return (
    <>
      {deliveries.error === null ? null : (
        <div role="alert" className="kit-form-alert">
          {t('sales.order.deliveries.failed')} <button type="button" className="kit-button" onClick={() => void deliveries.refetch()}>{t('error.retry')}</button>
        </div>
      )}
      {noRate.alert}
      <FormView
        actions={(
          <>
            {mayWrite && (order.status === 'confirmed' || (order.status === 'draft' && !order.fromJob)) ? (
              <Link className="kit-button" href={`/sales/orders/${id}/edit`}>{t('sales.edit')}</Link>
            ) : null}
            {mayWrite && order.status === 'draft' && !order.fromJob && order.override !== 'pending'
              ? <button type="button" className="kit-button kit-button-primary" onClick={open('confirm')}>{t('sales.order.confirm')}</button> : null}
            {start ? (
              <Link className={progress.invoice === 'to_invoice' ? 'kit-button' : 'kit-button kit-button-primary'} href={`/sales/deliveries/new?orderId=${id}`}>{t('sales.order.delivery')}</Link>
            ) : null}
            {mayBook && (bookable.data?.items.length ?? 0) > 0
              ? <Link className="kit-button" href={`/sales/bookings/new?orderId=${id}`}>{t('sales.booking.make')}</Link> : null}
            {sold && permissions.includes('invoices:write') ? (
              <CreateInvoice partyId={order.partyId} texts={order.texts} deliveryIds={live.filter((d) => d.status === 'posted').map((d) => d.id)} />
            ) : null}
          </>
        )}
        more={[
          mayWrite && order.status === 'draft' && !order.fromJob ? { label: t('sales.delete'), onSelect: open('delete') } : null,
          mayWrite && order.status === 'confirmed' ? { label: t('sales.order.close'), onSelect: open('close') } : null,
          mayWrite && order.status === 'confirmed' ? { label: t('sales.order.cancel'), onSelect: open('cancel') } : null,
        ].filter((x) => x !== null)}
        badge={order.status === 'draft' && order.override === 'pending' ? `${t('sales.order.status.draft')} · ${t('sales.order.waitingApproval')}` : orderWord(order.status, progress.invoice === 'to_invoice')}
        status={<StatusBar label={t('sales.status.step')} steps={orderSteps(order.status)}
          current={order.status === 'draft' && order.quoteId !== null ? 'sent' : order.status} />}
        linked={linked.length === 0 ? undefined : <RelatedRecords label={t('sales.related')} links={linked} />}
        title={order.number === null ? t('sales.order.title.draft') : t('sales.order.title', { number: order.number })}
        fields={(
          <>
          {order.fromJob ? <p className="admin-notice">{t('sales.order.fromJob')}</p> : null}
          {order.status === 'draft' && order.override !== 'none' ? (
            <p className="admin-notice">{t(order.override === 'pending' ? 'sales.order.override.pending' : 'sales.order.override.approved')}</p>
          ) : null}
          {/* Until it is invoiced: an order closes as soon as everything is delivered, often before its invoice. */}
          {(order.status === 'draft' || (order.status === 'confirmed' && progress.invoice !== 'invoiced') || (order.status === 'closed' && progress.invoice === 'to_invoice'))
            && order.amounts.total !== null
            ? <BuyerAddressHint partyId={order.partyId} total={order.amounts.total} taxable={order.amounts.taxable ?? undefined} /> : null}
          <dl className="admin-facts" aria-label={t('sales.facts')}>
            <dt>{t('sales.party')}</dt><dd>{order.partyName}</dd>
            <dt>{t('sales.date')}</dt><dd>{formatDate(order.businessDate)}</dd>
            {order.amounts.placeOfSupply === null ? null : <><dt>{t('sales.amounts.placeOfSupply')}</dt><dd>{stateName(order.amounts.placeOfSupply) ?? order.amounts.placeOfSupply}</dd></>}
            {sold ? <><dt>{t('sales.order.invoiceStatus')}</dt><dd>{t(`sales.order.invoiceStatus.${progress.invoice}`)}</dd></> : null}
            {order.stock === null ? null : <><dt>{t('sales.order.stock')}</dt><dd><StockBadge value={order.stock} /><div>{t('sales.order.stock.hint')}</div></dd></>}
            {live.every((d) => d.courier === null) ? null : <><dt>{t('sales.courier')}</dt><dd>{live.map((d) => d.courier === null ? null : (
              <div key={d.id}>{t('sales.order.delivery.courier', { number: d.number ?? t('sales.draft'), courier: courierText(d.courier) })}</div>))}</dd></>}
            {bookings.items.filter((b) => b.status !== 'cancelled').map((b) => <Advance key={b.id} id={b.id} number={b.number ?? ''} />)}
            <ShipFact shipTo={order.shipTo} />
            {order.agent === null ? null : <><dt>{t('sales.agent')}</dt><dd>{order.agent.name}</dd></>}
            <dt>{t('sales.notes')}</dt><dd>{order.notes ?? t('sales.noNotes')}</dd>
            {order.closeReason === null ? null : <><dt>{t('sales.order.closeReason')}</dt><dd>{order.closeReason}</dd></>}
          </dl>
          </>
        )}
        tabsLabel={t('sales.lines')}
        tabs={[{ key: 'lines', label: t('sales.lines'), content: (
          <>
            <LinesTable number={order.number} lines={order.lines} texts={order.texts} status={order.status} />
            <AmountsSummary number={order.number} amounts={order.amounts} />
          </>
        ) }]} />

      <OverrideConfirm open={dialog === 'confirm'} onOpenChange={shut} title={t('sales.order.confirm.title')} body={t('sales.order.confirm.body')}
        action={t('sales.order.confirm')} overrideBody={t('sales.order.override.body')} overrideAction={t('sales.order.override')}
        onConfirm={async () => t('sales.order.confirmed', { number: (await confirm.submit({ id })).number })}
        onAskOverride={async () => { await override.submit({ id }); return t('sales.order.overridden'); }} />

      <ConfirmDialog open={dialog === 'delete'} onOpenChange={shut} messages={SALES_MESSAGES} title={t('sales.order.delete.title')}
        body={t('sales.order.delete.body')} action={t('sales.delete')} keep done={t('sales.order.deleted')}
        onConfirm={async () => { await remove.submit({ id }); router.push('/sales/orders'); }} />

      <FormDialog open={dialog === 'close'} onOpenChange={shut} title={t('sales.order.close.title')} description={t('sales.order.close.body')}
        schema={closeSchema} defaultValues={{ reason: '' }} messages={SALES_MESSAGES} cancel={t('sales.cancel')} action={t('sales.order.close')} onSubmit={async (v) => {
          const { short } = await close.submit({ id, ...v });
          shut(false);
          later(t(short ? 'sales.order.closedShort' : 'sales.order.closed'));
        }}>
        <TextAreaField name="reason" label={t('sales.reason')} />
      </FormDialog>

      <ReasonDialog open={dialog === 'cancel'} onOpenChange={shut} messages={SALES_MESSAGES} title={t('sales.order.cancel.title')}
        action={t('sales.order.cancel')} done={t('sales.order.cancelled')}
        onConfirm={(why) => cancel.submit({ id, reason: why })} />
    </>
  );
}
