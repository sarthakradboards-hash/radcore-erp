// A booking as its form holds it (RAD-127): the order line and unit, and the advance flat; it goes to the contract with the advance
// nested. The checks are the contract's own.
import { indiaDate } from '@radcore/lib-common';
import { createBooking } from '@radcore/lib-sales/contract';
import { z } from 'zod';
import { t } from '../../../../lib/i18n/index.ts';

const shape = createBooking.input.shape;
const advance = shape.advance.shape;

export const bookingSchema = z.object({
  orderLineId: z.string().min(1, t('sales.booking.form.line.none')).pipe(shape.orderLineId),
  serialNo: z.string().trim().min(1, t('sales.booking.form.serial.none')).pipe(shape.serialNo),
  // The enquiry it follows, if any: an empty box means none.
  leadId: z.string().transform((s) => (s === '' ? undefined : s)).pipe(shape.leadId),
  amount: advance.amount,
  // An empty box means none.
  reference: z.string().trim().transform((s) => (s === '' ? undefined : s)).pipe(advance.reference),
  accountId: z.string().min(1, t('sales.booking.advance.account.none')).pipe(advance.accountId),
  businessDate: advance.businessDate,
}).transform((v) => ({ orderLineId: v.orderLineId, serialNo: v.serialNo, ...(v.leadId === undefined ? {} : { leadId: v.leadId }),
  advance: { amount: v.amount, accountId: v.accountId, businessDate: v.businessDate, ...(v.reference === undefined ? {} : { reference: v.reference }) } }));
export type BookingInput = z.input<typeof bookingSchema>;
export type BookingValues = z.output<typeof bookingSchema>;

export const NEW_BOOKING: BookingInput = { orderLineId: '', serialNo: '', leadId: '', amount: '', reference: '', accountId: '', businessDate: indiaDate(new Date()) };

/** The unit filled in unasked: the only free one, and never a damaged one. */
export const onlyUnit = (units: readonly { serialNo: string; condition: string }[], more: boolean) =>
  (units.length === 1 && !more && units[0]!.condition !== 'damaged' ? units[0]!.serialNo : null);
