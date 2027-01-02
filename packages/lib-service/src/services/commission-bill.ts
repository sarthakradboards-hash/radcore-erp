// An agent's month of commission as a draft purchase bill (D-055; ADR-008 §7c): lib-service is the lowest library that
// may call both what's owed (lib-sales) and the draft (lib-purchasing). It only makes the draft: a person attaches the
// agent's bill and posts it, under GST, TDS and the payment limit's own rules.
import { dec, formatDate, type In, moneyString, type Out, roundMoney } from '@radcore/lib-common';
import { AppError, type Ctx, today } from '@radcore/lib-platform';
import { addBill, buyingFrom, liveBills } from '@radcore/lib-purchasing';
import { commissionDue, holdCommission } from '@radcore/lib-sales';
import type { draftCommissionBill } from '../contract.ts';

export async function commissionBill(ctx: Ctx, input: In<typeof draftCommissionBill>): Promise<Out<typeof draftCommissionBill>> {
  if (!ctx.can('agents:read')) throw new AppError('forbidden', 'You need to see agents’ commission to bill it');
  const [y = 0, m = 0] = input.month.split('-').map(Number);
  const upTo = `${input.month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
  const { due, carried } = await commissionDue(ctx, input.partyId, upTo);
  const live = await liveBills(ctx, carried.map((l) => l.billId));
  // A later month's bill took in everything earlier: drafting an earlier one now would pay or claw back its share again.
  const later = carried.filter((l) => l.upTo > upTo && live.has(l.billId)).map((l) => l.upTo).toSorted().at(-1);
  if (later !== undefined) {
    const name = new Date(`${later}T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    throw new AppError('later_month_billed', `${name} is already billed for this agent, and it covers earlier months. Choose ${name} or later.`);
  }
  // The bill takes, invoice by invoice, what's due now less what live bills already carry: so a payment reversed, a
  // credit note or a cancellation after billing comes off the next one.
  const lines = [...due].map(([invoiceId, now]) => ({ invoiceId, amount: roundMoney(carried
    .filter((l) => l.invoiceId === invoiceId && live.has(l.billId)).reduce((s, l) => s.minus(dec(l.amount)), dec(now))) }))
    .filter((l) => !dec(l.amount).isZero());
  const amount = roundMoney(lines.reduce((s, l) => s.plus(dec(l.amount)), dec('0')));
  if (dec(amount).lt(0)) {
    throw new AppError('nothing_to_bill', `More has been taken back than is due: ₹${amount} stays to come off a later month, and no bill is made`);
  }
  if (dec(amount).isZero()) throw new AppError('nothing_to_bill', 'Nothing is due to this agent up to that month’s end');
  const supplier = await buyingFrom(ctx, input.partyId);
  const figure = moneyString().parse(amount);
  const { id } = await addBill(ctx, { supplierId: input.partyId, businessDate: today(), supplierInvoiceNumber: input.supplierInvoiceNumber,
    supplierInvoiceDate: input.supplierInvoiceDate, supplierGstin: supplier.gstin, statedTotal: figure, fileId: null, notes: null,
    lines: [{ kind: 'charge', charge: 'other', description: `Commission on sales up to ${formatDate(upTo)}`, hsn: input.hsn, amount: figure }] });
  await holdCommission(ctx, { agentId: input.partyId, billId: id, upTo }, lines);
  return { id };
}
