// An agent's month of commission as a draft purchase bill (D-055; ADR-008 §7c): lib-service is the lowest library that
// may call both what's owed (lib-sales) and the draft (lib-purchasing). It only makes the draft: a person attaches the
// agent's bill and posts it, under GST, TDS and the payment limit's own rules.
import { dec, formatDate, formatMoney, type In, moneyString, type Out, roundMoney } from '@radcore/lib-common';
import { AppError, type Ctx, today } from '@radcore/lib-platform';
import { addBill, buyingFrom, liveBills } from '@radcore/lib-purchasing';
import { commissionAgents, commissionDue, holdCommission } from '@radcore/lib-sales';
import type { draftCommissionBill, listCommissionBills } from '../contract.ts';

const monthEnd = (month: string): string => {
  const [y = 0, m = 0] = month.split('-').map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
};
const sum = (of: readonly string[]) => roundMoney(of.reduce((s, x) => s.plus(dec(x)), dec('0')));

/** How an agent stands up to a day: what's due, what live bills hold of those invoices, and what the next bill takes,
 * invoice by invoice, so a payment reversed, a credit note or a cancellation after billing comes off it. */
async function standing(ctx: Ctx, agentId: string, upTo: string, o: { hold?: boolean; key: 'bills:write' | 'agents:read' }) {
  const { due, carried } = await commissionDue(ctx, agentId, upTo, o);
  const live = await liveBills(ctx, carried.map((l) => l.billId), o.key);
  const held = carried.filter((l) => live.has(l.billId));
  const lines = [...due].map(([invoiceId, now]) => ({ invoiceId, held: sum(held.filter((l) => l.invoiceId === invoiceId).map((l) => l.amount)), now }));
  return {
    lines: lines.map((l) => ({ invoiceId: l.invoiceId, amount: roundMoney(dec(l.now).minus(dec(l.held))) })).filter((l) => !dec(l.amount).isZero()),
    due: sum(lines.map((l) => l.now)), billed: sum(lines.map((l) => l.held)),
    // A later month's bill took in everything earlier: drafting an earlier one would pay or claw back its share again.
    later: held.filter((l) => l.upTo > upTo).map((l) => l.upTo).toSorted().at(-1)?.slice(0, 7) ?? null,
  };
}

export async function commissionBills(ctx: Ctx, { month }: In<typeof listCommissionBills>): Promise<Out<typeof listCommissionBills>> {
  const upTo = monthEnd(month);
  const items = [];
  // shortcut: one working per agent; batch them when agents run to hundreds.
  for (const a of await commissionAgents(ctx, upTo)) {
    const s = await standing(ctx, a.partyId, upTo, { key: 'agents:read' });
    items.push({ ...a, due: s.due, billed: s.billed, left: roundMoney(dec(s.due).minus(dec(s.billed))), laterMonth: s.later });
  }
  return { items };
}

export async function commissionBill(ctx: Ctx, input: In<typeof draftCommissionBill>): Promise<Out<typeof draftCommissionBill>> {
  if (!ctx.can('agents:read')) throw new AppError('forbidden', 'You need to see agents’ commission to bill it');
  // A far-off month, once billed, would block every earlier one.
  if (input.month > today().slice(0, 7)) throw new AppError('date_in_future', 'Choose this month or an earlier one');
  const upTo = monthEnd(input.month);
  const { lines, later } = await standing(ctx, input.partyId, upTo, { hold: true, key: 'bills:write' });
  if (later !== null) {
    const name = new Date(`${later}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    throw new AppError('later_month_billed', `${name} is already billed for this agent, and it covers earlier months. Choose ${name} or later.`);
  }
  const amount = sum(lines.map((l) => l.amount));
  if (dec(amount).lt(0)) {
    throw new AppError('nothing_to_bill', `More has been taken back than is due: ${formatMoney(amount)} stays to come off a later month, and no bill is made`);
  }
  if (dec(amount).isZero()) throw new AppError('nothing_to_bill', 'Nothing is due to this agent up to that month’s end');
  const supplier = await buyingFrom(ctx, input.partyId);
  const figure = moneyString().parse(amount);
  const { id } = await addBill(ctx, { supplierId: input.partyId, businessDate: today(), supplierInvoiceNumber: input.supplierInvoiceNumber,
    supplierInvoiceDate: input.supplierInvoiceDate, supplierGstin: supplier.gstin, statedTotal: moneyString().parse('0'), fileId: null, notes: null,
    lines: [{ kind: 'charge', charge: 'other', description: `Commission on sales up to ${formatDate(upTo)}`, hsn: input.hsn, amount: figure }] });
  await holdCommission(ctx, { agentId: input.partyId, billId: id, upTo }, lines);
  return { id };
}
