'use client';
// A new vehicle booking (RAD-127): a unit held for a customer's order line, with its advance.
import { createBooking, listBookings } from '@radcore/lib-sales/contract';
import { useSearchParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { BookingForm } from '../booking-form.tsx';
import { NEW_BOOKING } from '../booking-values.ts';
import { MaySave } from '../../../may-save.tsx';

export default function NewBookingPage() {
  const router = useRouter();
  const orderId = useSearchParams().get('orderId');
  const create = useApiMutation(createBooking, { invalidates: [listBookings] });
  return (
    <MaySave by={createBooking}>
      <h1 id="new-booking">{t('sales.booking.new.title')}</h1>
      <BookingForm labelledBy="new-booking" initial={NEW_BOOKING} orderId={orderId} submit={t('sales.booking.form.save')}
        onSubmit={async (v) => {
          const { id, number, receipt } = await create.submit(v);
          later(receipt.status === 'posted' ? t('sales.booking.new.saved', { number }) : t('sales.booking.new.saved.waiting', { number }));
          router.push(`/sales/bookings/${id}`);
        }} />
    </MaySave>
  );
}
