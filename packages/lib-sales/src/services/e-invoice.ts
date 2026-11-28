// E-invoice fields (M5-15, RAD-161; ADR-010 §12, RC-116, D-03): entered by hand on a posted invoice, each written once
// (the guard's write-once columns, migration 0118), and printed: the IRN, the acknowledgement and, while the IRN is live,
// the signed QR as a QR code. A live IRN blocks cancelling the invoice (irn_live, invoice-cancel.ts); its cancellation on
// the portal is recorded here first. The portal link stays in M9 (M9-03).
//   locks: the invoice's row alone, FOR UPDATE: nothing here posts, so no period lock
import { invoices, salesTx } from '@radcore/db/sales';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { indiaDate } from '@radcore/lib-common';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { cancelEInvoice, recordEInvoice } from '../contract.ts';
import { invoiceOf, wrongStatus } from './invoices.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
/** The most a QR code holds at error level M (version 40, byte mode), which the print draws it at: more would fail every
 * reprint (the architect on #481). The IRP's signed QR fits. */
const QR_MAX_BYTES = 2331;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;

/** PUT /sales/invoices/:id/e-invoice: once, on a posted invoice. */
export async function recordEInvoiceNow(ctx: Ctx, e: In<typeof recordEInvoice>): Promise<Out<typeof recordEInvoice>> {
  const inv = await invoiceOf(ctx, e.id, 'invoices:write', true);
  if (inv.status !== 'posted') throw wrongStatus(inv.status, 'given an e-invoice');
  if (inv.irn !== null) throw new AppError('irn_recorded', 'This invoice’s e-invoice is already entered');
  if (Buffer.byteLength(e.qr, 'utf8') > QR_MAX_BYTES) {
    throw new AppError('qr_too_long', `A QR code holds at most ${String(QR_MAX_BYTES)} bytes: paste the IRP's signed QR text as it is`,
      [{ path: ['qr'], code: 'qr_too_long', message: `At most ${String(QR_MAX_BYTES)} bytes` }]);
  }
  if (e.ackDate > indiaDate(new Date())) {
    throw new AppError('date_in_future', 'The acknowledgement date is after today', [{ path: ['ackDate'], code: 'date_in_future', message: 'After today' }]);
  }
  await salesTx(ctx).update(invoices).set({ irn: e.irn.toLowerCase(), irnAckNumber: e.ackNumber, irnAckDate: e.ackDate, irnQr: e.qr })
    .where(eq(invoices.id, e.id));
  return {};
}

/** POST /sales/invoices/:id/e-invoice/cancel: the IRN's cancellation on the portal, recorded once. */
export async function cancelEInvoiceNow(ctx: Ctx, { id }: In<typeof cancelEInvoice>): Promise<Out<typeof cancelEInvoice>> {
  const inv = await invoiceOf(ctx, id, 'invoices:write', true);
  if (inv.irn === null) throw new AppError('no_irn', 'This invoice has no e-invoice to cancel');
  if (inv.irnCancelledAt !== null) throw new AppError('irn_cancelled', 'Its IRN’s cancellation is already recorded');
  await salesTx(ctx).update(invoices).set({ irnCancelledAt: new Date() }).where(eq(invoices.id, id));
  return {};
}
