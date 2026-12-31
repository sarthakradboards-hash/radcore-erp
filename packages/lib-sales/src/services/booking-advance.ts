// A booking's advance on its invoice (RAD-278; ADR-007): as the invoice posts, what's left of each delivered booking's
// held receipts is applied, at most what's left to pay. A cancelled booking's leftover stays the customer's credit.
import { deliveryLines, invoiceLines, salesTx, vehicleBookings } from '@radcore/db/sales';
import { allocatePayment, heldLeft, holdHeld, paidOf } from '@radcore/lib-accounts';
import { dec, moneyString } from '@radcore/lib-common';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';

/** What a booking's receipts are held for. */
export const BOOKINGS_TABLE = 'vehicle_bookings';

const billed = async (ctx: Ctx, invoiceId: string): Promise<string[]> => (await salesTx(ctx).select({ id: vehicleBookings.id }).from(invoiceLines)
  .innerJoin(deliveryLines, eq(deliveryLines.id, invoiceLines.deliveryLineId))
  .innerJoin(vehicleBookings, and(eq(vehicleBookings.orderLineId, deliveryLines.orderLineId), isNull(vehicleBookings.cancelledOn)))
  .where(eq(invoiceLines.invoiceId, invoiceId)).orderBy(asc(vehicleBookings.id))).map((r) => r.id);

/** Before the invoice is locked: the receipts held for the bookings its draft bills, locked (after the period). */
export async function holdAdvances(ctx: Ctx, invoiceId: string) {
  const bookings = await billed(ctx, invoiceId);
  return { bookings, receipts: await holdHeld(ctx, BOOKINGS_TABLE, bookings) };
}

/** Once it's posted, its deliveries still locked. An allocation is dated the later of the receipt and the invoice. */
export async function applyAdvances(ctx: Ctx, invoice: { id: string; businessDate: string; total: string },
  held: Awaited<ReturnType<typeof holdAdvances>>): Promise<void> {
  if (held.bookings.length === 0) return;
  const delivered = await salesTx(ctx).select({ id: vehicleBookings.id }).from(vehicleBookings)
    .where(and(inArray(vehicleBookings.id, held.bookings), eq(vehicleBookings.status, 'delivered'))).orderBy(asc(vehicleBookings.id));
  let due = dec(invoice.total).minus((await paidOf(ctx, 'invoices', [invoice.id])).get(invoice.id)?.paid ?? '0');
  for (const booking of delivered) {
    for (const r of (await heldLeft(ctx, { table: BOOKINGS_TABLE, id: booking.id })).receipts) {
      const receivedOn = held.receipts.find((x) => x.id === r.id)?.businessDate;
      const use = dec(r.left).lt(due) ? dec(r.left) : due;
      // One taken after the lock above isn't applied here: it's left for a hand.
      if (receivedOn === undefined || !use.gt(0)) continue;
      await allocatePayment(ctx, { id: r.id, businessDate: receivedOn > invoice.businessDate ? receivedOn : invoice.businessDate,
        lines: [{ documentTable: 'invoices', documentId: invoice.id, amount: moneyString().parse(use.toFixed(2)) }] });
      due = due.minus(use);
    }
  }
}

/** Refused if the draft now bills other bookings than the ones whose receipts were locked. */
export async function sameBookings(ctx: Ctx, invoiceId: string, held: { bookings: readonly string[] }): Promise<void> {
  if ((await billed(ctx, invoiceId)).join() !== held.bookings.join()) {
    throw new AppError('version_changed', 'This invoice changed while it was being posted: post it again');
  }
}
