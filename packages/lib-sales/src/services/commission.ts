// Commission (D-055, slice 2): worked out as an invoice posts, taken back by a credit note or a cancellation, never posted.
// Due to the agent once the customer has paid the invoice (slice 3), judged as the list is read.
// Per scooter: only lines of items with a chassis number count, for both bases.
import { agents, commissionBillLines, commissions, creditNotes, salesTx } from '@radcore/db/sales';
import { dec, type In, type Money, moneyString, type Out, roundMoney } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { itemFlags } from '@radcore/lib-stock';
import { and, asc, between, eq, inArray, isNull, lte } from 'drizzle-orm';
import type { listCommissions } from '../contract.ts';
import { partyNames } from './party-names.ts';
import { invoicesPaid } from './commission-paid.ts';

type Line = { itemId: string; qty: string | null; taxable: string | null };
type Basis = 'percent' | 'fixed';

async function scooters(ctx: Ctx, lines: readonly Line[]) {
  const flags = await itemFlags(ctx, lines.map((l) => l.itemId));
  const mine = lines.filter((l) => flags.get(l.itemId)?.hasChassis === true);
  return { value: mine.reduce((s, l) => s.plus(dec(l.taxable ?? '0')), dec('0')), qty: mine.reduce((s, l) => s.plus(dec(l.qty ?? '0')), dec('0')) };
}

const earned = (basis: Basis, rate: string, { value, qty }: Awaited<ReturnType<typeof scooters>>) =>
  roundMoney(basis === 'percent' ? value.times(rate).div(100) : qty.times(rate));
const negated = (m: string) => roundMoney(dec('0').minus(m));

/** As an invoice posts: on the agent's terms of that moment, whether or not they've been switched off since it was drafted. */
export async function earnOnInvoice(ctx: Ctx, inv: { id: string; agentId: string | null; businessDate: string }, lines: readonly Line[]): Promise<void> {
  if (inv.agentId === null) return;
  const sold = await scooters(ctx, lines);
  if (sold.value.isZero() && sold.qty.isZero()) return;
  const [terms] = await salesTx(ctx).select({ basis: agents.basis, figure: agents.figure }).from(agents).where(eq(agents.partyId, inv.agentId));
  if (terms === undefined) throw new Error('an invoice’s agent has terms');
  await salesTx(ctx).insert(commissions).values({ agentId: inv.agentId, invoiceId: inv.id, businessDate: inv.businessDate,
    value: roundMoney(sold.value), basis: terms.basis, rate: terms.figure, amount: earned(terms.basis as Basis, terms.figure, sold) });
}

/** As a credit note posts, on the invoice's own terms. A fixed amount goes back only with the goods; a percentage also with a
 * cut in price. */
export async function takeBackOnNote(ctx: Ctx, note: { id: string; invoiceId: string | null; businessDate: string; kind: string },
  lines: readonly Line[]): Promise<void> {
  if (note.invoiceId === null) return;
  const [first] = await salesTx(ctx).select({ agentId: commissions.agentId, basis: commissions.basis, rate: commissions.rate }).from(commissions)
    .where(and(eq(commissions.invoiceId, note.invoiceId), isNull(commissions.creditNoteId))).orderBy(asc(commissions.createdAt)).limit(1);
  if (first === undefined) return;
  const back = await scooters(ctx, lines);
  const gone = { value: back.value, qty: note.kind === 'goods' ? back.qty : dec('0') };
  const amount = earned(first.basis as Basis, first.rate, gone);
  if (gone.value.isZero() && dec(amount).isZero()) return;
  await salesTx(ctx).insert(commissions).values({ ...first, invoiceId: note.invoiceId, creditNoteId: note.id, businessDate: note.businessDate,
    value: negated(roundMoney(gone.value)), amount: negated(amount) });
}

/** A cancelled invoice or credit note: the opposite of what it still has standing, dated the cancellation's day. An invoice's
 * notes are cancelled before it, so theirs already come to nothing. */
export async function undoCommission(ctx: Ctx, of: { invoiceId: string } | { creditNoteId: string }, businessDate: string): Promise<void> {
  const rows = await salesTx(ctx).select().from(commissions)
    .where('invoiceId' in of ? eq(commissions.invoiceId, of.invoiceId) : eq(commissions.creditNoteId, of.creditNoteId))
    .orderBy(asc(commissions.createdAt));
  const first = rows[0];
  if (first === undefined) return;
  const value = roundMoney(rows.reduce((s, r) => s.plus(dec(r.value)), dec('0')));
  const amount = roundMoney(rows.reduce((s, r) => s.plus(dec(r.amount)), dec('0')));
  if (dec(value).isZero() && dec(amount).isZero()) return;
  const { agentId, invoiceId, creditNoteId, basis, rate } = first;
  await salesTx(ctx).insert(commissions).values({ agentId, invoiceId, creditNoteId: 'invoiceId' in of ? null : creditNoteId, basis, rate,
    businessDate, value: negated(value), amount: negated(amount) });
}

/** For an agent's draft bill (lib-service, ADR-008 §7c): what's due now on each invoice up to a day (its rows if the
 * customer has paid it, else 0), and what bills carry of each. `hold` keeps the agent until the transaction ends, so two
 * drafts can't take the same commission. */
export async function commissionDue(ctx: Ctx, agentId: string, upTo: string, o: { hold?: boolean } = {}) {
  if (o.hold === true) await salesTx(ctx).select({ id: agents.partyId }).from(agents).where(eq(agents.partyId, agentId)).for('no key update');
  const rows = await salesTx(ctx).select({ invoiceId: commissions.invoiceId, amount: commissions.amount }).from(commissions)
    .where(and(eq(commissions.agentId, agentId), lte(commissions.businessDate, upTo)));
  const ids = [...new Set(rows.map((r) => r.invoiceId))];
  const { paid } = await invoicesPaid(ctx, ids);
  const due = new Map<string, string>(ids.map((id) => [id,
    roundMoney(rows.filter((r) => r.invoiceId === id && paid.has(id)).reduce((s, r) => s.plus(dec(r.amount)), dec('0')))]));
  const carried = await salesTx(ctx).select({ invoiceId: commissionBillLines.invoiceId, billId: commissionBillLines.billId,
    amount: commissionBillLines.amount, upTo: commissionBillLines.upTo }).from(commissionBillLines)
    .where(eq(commissionBillLines.agentId, agentId));
  return { due, carried };
}

/** Every agent with commission up to a day, with their names: who a month's bills are for. */
export async function commissionAgents(ctx: Ctx, upTo: string): Promise<{ partyId: string; name: string }[]> {
  const rows = await salesTx(ctx).select({ id: commissions.agentId }).from(commissions).where(lte(commissions.businessDate, upTo));
  const ids = [...new Set(rows.map((r) => r.id))];
  const names = await partyNames(ctx, ids);
  return ids.map((partyId) => ({ partyId, name: names.get(partyId) ?? '' })).toSorted((a, b) => a.name.localeCompare(b.name));
}

/** Records what a bill carries of each invoice. */
export async function holdCommission(ctx: Ctx, bill: { agentId: string; billId: string; upTo: string },
  lines: readonly { invoiceId: string; amount: string }[]): Promise<void> {
  await salesTx(ctx).insert(commissionBillLines).values(lines.map((l) => ({ ...bill, ...l })));
}

/** GET /agents/commissions (agents:read): one month's rows and total for each agent. */
export async function commissionsOfMonth(ctx: Ctx, { month }: In<typeof listCommissions>): Promise<Out<typeof listCommissions>> {
  const [y = 0, m = 0] = month.split('-').map(Number);
  const last = `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
  const rows = await salesTx(ctx).select({ agentId: commissions.agentId, date: commissions.businessDate, invoiceId: commissions.invoiceId,
    creditNoteId: commissions.creditNoteId, value: commissions.value, basis: commissions.basis, rate: commissions.rate,
    amount: commissions.amount }).from(commissions).where(between(commissions.businessDate, `${month}-01`, last))
    .orderBy(asc(commissions.businessDate), asc(commissions.createdAt));
  const { found: numbered, paid } = await invoicesPaid(ctx, rows.map((r) => r.invoiceId));
  const cancelled = new Set(numbered.filter((i) => i.status === 'cancelled').map((i) => i.id));
  const notes = await salesTx(ctx).select({ id: creditNotes.id, number: creditNotes.number, owner: creditNotes.owner }).from(creditNotes)
    .where(inArray(creditNotes.id, rows.flatMap((r) => r.creditNoteId ?? [])));
  // A document's number only for who may see that document; the money is the books'.
  const number = new Map([...numbered, ...notes].filter((d) => ctx.can('sales:read', { owner: d.owner })).map((d) => [d.id, d.number ?? '']));
  const names = await partyNames(ctx, rows.map((r) => r.agentId));
  const ids = [...new Set(rows.map((r) => r.agentId))];
  return { items: ids.map((partyId) => {
    const mine = rows.filter((r) => r.agentId === partyId);
    const sumOf = (of: typeof rows) => roundMoney(of.reduce((s, r) => s.plus(dec(r.amount)), dec('0')));
    return { partyId, name: names.get(partyId) ?? '', total: sumOf(mine), due: sumOf(mine.filter((r) => paid.has(r.invoiceId))),
      rows: mine.map((r) => ({ date: r.date, invoiceId: r.invoiceId, invoiceNumber: number.get(r.invoiceId) ?? '',
        creditNoteNumber: r.creditNoteId === null ? null : number.get(r.creditNoteId) ?? '', value: r.value as Money, basis: r.basis as Basis,
        rate: moneyString().parse(r.rate), amount: r.amount as Money, customerPaid: cancelled.has(r.invoiceId) ? null : paid.has(r.invoiceId) })) };
  }).toSorted((a, b) => a.name.localeCompare(b.name)) };
}
