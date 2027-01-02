'use client';
// A unit for a booked booking that holds none, as one whose delivery was returned: typed, or picked from the model's free ones.
import { chooseBookingUnit, getBooking, listBookings } from '@radcore/lib-sales/contract';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { Dialog } from '../../../../../components/ui/dialog/dialog.tsx';
import { FormActions } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form } from '../../../../../components/ui/form/form.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { Units } from '../booking-form.tsx';
import { BOOKING_MESSAGES } from '../shared.ts';

const schema = z.object({ serialNo: z.string().trim().min(1, t('sales.booking.form.serial.none')).pipe(chooseBookingUnit.input.shape.serialNo) });

export function ChooseUnit({ id, itemId, open, onOpenChange }: { id: string; itemId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const choose = useApiMutation(chooseBookingUnit, { invalidates: [getBooking, listBookings] });
  const { permissions } = useMe();
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('sales.booking.unit.choose')} description={t('sales.booking.unit.choose.body')}>
      <Form schema={schema} saved={false} messages={BOOKING_MESSAGES} defaultValues={{ serialNo: '' }}
        onSubmit={async (v) => {
          await choose.submit({ id, serialNo: v.serialNo });
          onOpenChange(false);
          later(t('sales.booking.unit.chosen', { serial: v.serialNo }));
        }}>
        <TextField name="serialNo" label={t('sales.booking.form.serial')} hint={t('sales.booking.form.serial.hint')} autoComplete="off" />
        {permissions.includes('stock:read') ? <Units itemId={itemId} /> : null}
        <FormActions cancel={t('sales.cancel')} submit={t('sales.booking.unit.choose')} />
      </Form>
    </Dialog>
  );
}
