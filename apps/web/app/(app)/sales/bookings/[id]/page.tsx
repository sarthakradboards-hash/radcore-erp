'use client';
// One vehicle booking (RAD-127 on RAD-117's contracts), in the record layout: what can be done at the top, where it is (the
// status bar), its order, receipts and unit (related records), the order total and advance (count cards), and its facts. A booked unit stays held for the customer until it is
// delivered or the booking is cancelled; another advance can be taken while it is booked. The advance is read live by the server
// (what was taken, and what is left of it), so nothing is worked out here.
import { dateString, dec, formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { addBookingAdvance, getBooking, listBookings } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { Dialog } from '../../../../../components/ui/dialog/dialog.tsx';
import { FormActions } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form } from '../../../../../components/ui/form/form.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { CountCards, Missing, RelatedRecords, StatusBar } from '../../../../../components/ui/record/record.tsx';
import { useCrumb } from '../../../../../components/shell/crumb.ts';
import { FormView } from '../../../../../components/ui/record/form-view.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { BuyerAddressHint } from '../../buyer-address-hint.tsx';
import { useMoneyAccounts } from '../../money-accounts.ts';
import { CancelBooking, RefundHeld } from './cancel-dialogs.tsx';
import { Checklist } from './checklist.tsx';
import { ChooseUnit } from './choose-unit.tsx';
import { bookingSteps } from '../../status.ts';
import { BOOKING_MESSAGES } from '../shared.ts';

const shape = addBookingAdvance.input.shape;
const advanceSchema = z.object({
  amount: shape.amount, accountId: z.string().min(1, t('sales.booking.advance.account.none')).pipe(shape.accountId), businessDate: dateString(),
  reference: z.string().trim().transform((s) => (s === '' ? undefined : s)).pipe(shape.reference),
});

export default function BookingPage() {
  const { id } = useParams<{ id: string }>();
  const { permissions } = useMe();
  const mayWrite = permissions.includes('bookings:write');
  const mayRefund = permissions.includes('bookings:refund_full') || permissions.includes('bookings:refund_part');
  const q = useApiQuery(getBooking, { id });
  const add = useApiMutation(addBookingAdvance, { invalidates: [getBooking, listBookings] });
  const accounts = useMoneyAccounts();
  const [dialog, setDialog] = useState<'advance' | 'cancel' | 'refund' | 'unit' | null>(null);
  const booking = q.data;
  useCrumb(booking === undefined ? null : booking.number ?? '');

  if (q.error !== null) return <Missing back={<p><Link href="/sales/bookings">{t('sales.back')}</Link></p>} text={t('sales.missing')} error={q.error} retry={q.refetch} />;
  if (booking === undefined) return <p>{t('loading')}</p>;

  const live = booking.status === 'booked';
  const total = booking.order.total;
  // Its delivery was returned: no unit is held, and one can be chosen while the order is still open.
  const unheld = live && !booking.unitHeld;
  const mayChoose = mayWrite && unheld && booking.orderConfirmed;
  // What to open, each only for who may open it (bookings:read alone opens none of them).
  const linked = [
    ...(permissions.includes('sales:read') ? [{ label: booking.order.number === null ? t('sales.booking.order') : t('sales.order.title', { number: booking.order.number }), href: `/sales/orders/${booking.orderId}` }] : []),
    ...(permissions.includes('payments:read') ? booking.receipts.map((r) => ({ label: t('sales.booking.receipt'), href: `/accounts/payments/${r.id}` })) : []),
    ...(permissions.includes('stock:read') && booking.unitId !== null ? [{ label: t('sales.booking.unit.open'), href: `/stock/units/${booking.unitId}` }] : []),
  ];

  return (
    <>
      <FormView
        actions={(
          <>
            {mayChoose ? <button type="button" className="kit-button kit-button-primary" onClick={() => setDialog('unit')}>{t('sales.booking.unit.choose')}</button> : null}
            {mayWrite && live && (!unheld || booking.orderConfirmed) && accounts !== 'hidden' ? <button type="button" className={unheld ? 'kit-button' : 'kit-button kit-button-primary'} onClick={() => setDialog('advance')}>{t('sales.booking.advance.add')}</button> : null}
            {mayWrite && live ? <button type="button" className="kit-button" onClick={() => setDialog('cancel')}>{t('sales.booking.cancel')}</button> : null}
            {mayWrite && mayRefund && booking.refundable && dec(booking.advance.left).gt(0)
              ? <button type="button" className="kit-button" onClick={() => setDialog('refund')}>{t('sales.booking.refund.later')}</button> : null}
          </>
        )}
        badge={t(`sales.booking.status.${booking.status}`)}
        status={<StatusBar label={t('sales.status.step')} steps={bookingSteps(booking.status)} current={booking.status} />}
        linked={linked.length === 0 ? undefined : <RelatedRecords label={t('sales.related')} links={linked} />}
        title={t('sales.booking.title', { number: booking.number ?? '' })}
        fields={(
          <>
            <CountCards label={t('sales.counts')} cards={[
              ...(total === null ? [] : [{ label: t('sales.booking.count.total'), value: formatMoney(total) }]),
              { label: t('sales.booking.count.taken'), value: formatMoney(booking.advance.taken) },
              { label: t('sales.booking.count.left'), value: formatMoney(booking.advance.left) },
              // Once delivered the invoice says what is owed, so it is only worked out while the booking is live.
              ...(total === null || !live ? [] : [{ label: t('sales.booking.count.due'), value: formatMoney(dec(total).minus(booking.advance.left).toFixed(2)) }]),
            ]} />
            {live && total !== null ? <BuyerAddressHint partyId={booking.partyId} total={total} /> : null}
            <dl className="admin-facts" aria-label={t('sales.facts')}>
              <dt>{t('sales.party')}</dt><dd>{booking.partyName}</dd>
              <dt>{t('sales.date')}</dt><dd>{formatDate(booking.businessDate)}</dd>
              <dt>{t('sales.booking.unit')}</dt><dd>{booking.serialNo} ({booking.name}, {booking.sku})</dd>
              {booking.cancelReason === null ? null : <><dt>{t('sales.booking.cancelReason')}</dt><dd>{booking.cancelReason}</dd></>}
            </dl>
            {live && booking.unitHeld ? <p>{t('sales.booking.held')}</p> : null}
            {unheld ? <p>{t(booking.orderConfirmed ? 'sales.booking.unheld' : 'sales.booking.unheld.closed', { serial: booking.serialNo })}</p> : null}
            {booking.unitCondition === 'damaged' && live && !unheld ? <p>{t('sales.booking.damaged')}</p> : null}
            {mayWrite && live && accounts === 'hidden' ? <p>{t('sales.booking.advance.account.hidden')}</p> : null}
          </>
        )}
        tabsLabel={t('sales.facts')} tabs={[]} />
      {booking.status === 'delivered' ? <Checklist id={id} checklist={booking.checklist} mayWrite={mayWrite} /> : null}

      {mayChoose ? <ChooseUnit id={id} itemId={booking.itemId} open={dialog === 'unit'} onOpenChange={(open) => setDialog(open ? 'unit' : null)} /> : null}
      <CancelBooking id={id} number={booking.number ?? ''} left={booking.advance.left} unheld={unheld} open={dialog === 'cancel'} onOpenChange={(open) => setDialog(open ? 'cancel' : null)} />
      <RefundHeld id={id} left={booking.advance.left} delivered={booking.status === 'delivered'} open={dialog === 'refund'} onOpenChange={(open) => setDialog(open ? 'refund' : null)} />

      <Dialog open={dialog === 'advance'} onOpenChange={(open) => setDialog(open ? 'advance' : null)} title={t('sales.booking.advance.title')} description={t('sales.booking.advance.body')}>
        {accounts === 'hidden' ? null : (
          <Form schema={advanceSchema} saved={false} messages={BOOKING_MESSAGES} defaultValues={{ amount: '', accountId: '', reference: '', businessDate: indiaDate(new Date()) }}
            onSubmit={async (v) => {
              const receipt = await add.submit({ id, ...v });
              setDialog(null);
              later(receipt.status === 'posted' && receipt.number !== null
                ? t('sales.booking.advance.taken', { number: receipt.number }) : t('sales.booking.advance.waiting'));
            }}>
            <TextField name="amount" label={t('sales.booking.advance.amount')} inputMode="decimal" autoComplete="off" />
            <SelectField name="accountId" label={t('sales.booking.advance.account')} placeholder={t('sales.booking.advance.account.none')} options={accounts ?? []} />
            <TextField name="businessDate" label={t('sales.booking.advance.date')} type="date" />
            <TextField name="reference" label={t('books.pay.reference')} hint={t('books.pay.reference.hint')} autoComplete="off" />
            <FormActions cancel={t('sales.cancel')} submit={t('sales.booking.advance.add')} />
          </Form>
        )}
      </Dialog>
    </>
  );
}
