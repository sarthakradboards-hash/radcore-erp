// The sales report's figures (D-094): summed in SQL from the posted lines, whose taxable value and cost are frozen at
// posting, so cost and profit agree with profit by bill; a serial correction's cost difference (D-068) is added as there.
import { channelOrders, creditNoteLines, creditNotes, deliveries, deliveryLines, invoiceLines, invoices, onDates, salesTx, unitSwaps } from '@radcore/db/sales';
import { accountNamesOf, moneyReceivedByAccount, swapCosts } from '@radcore/lib-accounts';
import { dec, roundMoney, sum, type Decimal, type In, type Out } from '@radcore/lib-common';
import { AppError, exportOf, principalsOf, type Ctx, type ModuleExport } from '@radcore/lib-platform';
import { itemLabels, placeNames } from '@radcore/lib-stock';
import { and, eq, inArray, sum as sumOf } from 'drizzle-orm';
import { salesByContract, salesByExport } from '../contract/sales-report.ts';

type By = In<typeof salesByContract>['by'];
type Group = { key: string | null; qty: string | null; amount: string | null; cost: string | null };
const CHANNELS: Record<string, string> = { in_store: 'In store', shopify: 'Shopify' };

const keyOf = (by: Exclude<By, 'payment'>, of: typeof invoiceLines | typeof creditNoteLines | typeof deliveryLines, head: typeof invoices | typeof creditNotes) => ({
  product: of.itemId, salesperson: head.owner, store: deliveries.locationId, channel: channelOrders.channel,
})[by];

/** The invoices' lines and the credit notes' lines of the dates, each summed by `by`, and the dates' serial corrections'
 * cost; a line's store and channel are its delivery's. */
async function soldAndReturned(ctx: Ctx, by: Exclude<By, 'payment'>, dates: { from: string; to: string }) {
  // The whole company's figures, never one person's (E7).
  if (!ctx.can('reports:read', { owner: '' })) throw new AppError('forbidden', 'You can’t see the accounts reports');
  const tx = salesTx(ctx);
  const sold = keyOf(by, invoiceLines, invoices);
  const back = keyOf(by, creditNoteLines, creditNotes);
  // Counted whatever became of the invoice, as its entry stays in Cost of Goods Sold.
  const swapped = new Map((await swapCosts(ctx, dates.from, dates.to)).map((s) => [s.swapId, s.cost]));
  const swaps = swapped.size === 0 ? [] : await tx.select({ id: unitSwaps.id, key: keyOf(by, deliveryLines, invoices) }).from(unitSwaps)
    .innerJoin(invoices, eq(invoices.id, unitSwaps.invoiceId))
    .innerJoin(deliveryLines, eq(deliveryLines.id, unitSwaps.deliveryLineId)).innerJoin(deliveries, eq(deliveries.id, deliveryLines.deliveryId))
    .leftJoin(channelOrders, eq(channelOrders.orderId, deliveries.orderId))
    .where(inArray(unitSwaps.id, [...swapped.keys()]));
  return [
    await tx.select({ key: sold, qty: sumOf(invoiceLines.qty), amount: sumOf(invoiceLines.taxable), cost: sumOf(invoiceLines.cost) })
      .from(invoiceLines).innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
      .innerJoin(deliveryLines, eq(deliveryLines.id, invoiceLines.deliveryLineId)).innerJoin(deliveries, eq(deliveries.id, deliveryLines.deliveryId))
      .leftJoin(channelOrders, eq(channelOrders.orderId, deliveries.orderId))
      .where(and(eq(invoices.status, 'posted'), onDates(invoices.businessDate, dates))).groupBy(sold),
    await tx.select({ key: back, qty: sumOf(creditNoteLines.qty), amount: sumOf(creditNoteLines.taxable), cost: sumOf(creditNoteLines.cost) })
      .from(creditNoteLines).innerJoin(creditNotes, eq(creditNotes.id, creditNoteLines.creditNoteId))
      .innerJoin(invoiceLines, eq(invoiceLines.id, creditNoteLines.invoiceLineId))
      .innerJoin(deliveryLines, eq(deliveryLines.id, invoiceLines.deliveryLineId)).innerJoin(deliveries, eq(deliveries.id, deliveryLines.deliveryId))
      .leftJoin(channelOrders, eq(channelOrders.orderId, deliveries.orderId))
      .where(and(eq(creditNotes.status, 'posted'), onDates(creditNotes.businessDate, dates))).groupBy(back),
    swaps.map((s) => ({ key: s.key, qty: null, amount: null, cost: swapped.get(s.id) ?? '0' })),
  ] as const satisfies readonly Group[][];
}

async function namesOf(ctx: Ctx, by: By, keys: string[]): Promise<(key: string) => string | undefined> {
  if (by === 'channel') return (k) => CHANNELS[k];
  if (by === 'salesperson') {
    const who = await principalsOf(ctx, keys);
    return (k) => who(k).displayName ?? 'System';
  }
  if (by === 'product') {
    const items = await itemLabels(ctx, keys);
    return (k) => {
      const item = items.get(k);
      return item === undefined ? undefined : `${item.name} (${item.sku})`;
    };
  }
  const names = by === 'store' ? await placeNames(ctx, keys) : await accountNamesOf(ctx, keys);
  return (k) => names.get(k);
}

/** GET /reports/sales-by. */
export async function salesBy(ctx: Ctx, { by, from, to }: In<typeof salesByContract>): Promise<Out<typeof salesByContract>> {
  const groups = new Map<string, { qty: Decimal; amount: Decimal; cost: Decimal }>();
  const add = (rows: readonly Group[], sign: '1' | '-1') => {
    for (const r of rows) {
      // Only a channel is ever empty: an order typed in here has no channel order.
      const key = r.key ?? 'in_store';
      const g = groups.get(key) ?? { qty: dec('0'), amount: dec('0'), cost: dec('0') };
      groups.set(key, { qty: g.qty.plus(dec(r.qty ?? '0').times(sign)), amount: g.amount.plus(dec(r.amount ?? '0').times(sign)),
        cost: g.cost.plus(dec(r.cost ?? '0').times(sign)) });
    }
  };
  if (by === 'payment') {
    add((await moneyReceivedByAccount(ctx, from, to)).map((r) => ({ key: r.accountId, qty: null, amount: r.amount, cost: null })), '1');
  } else {
    const [sold, back, swaps] = await soldAndReturned(ctx, by, { from, to });
    add(sold, '1');
    add(back, '-1');
    add(swaps, '1');
  }
  const name = await namesOf(ctx, by, [...groups.keys()]);
  const figures = (amount: string, cost: string) => (by === 'payment' ? { amount, cost: null, profit: null }
    : { amount, cost, profit: roundMoney(dec(amount).minus(dec(cost))) });
  const rows = [...groups].map(([key, g]) => ({ key, name: name(key) ?? key, qty: by === 'product' ? g.qty.toString() : null,
    ...figures(roundMoney(g.amount), roundMoney(g.cost)) }))
    .toSorted((a, b) => dec(b.amount).cmp(dec(a.amount)) || a.name.localeCompare(b.name));
  const total = (of: 'amount' | 'cost') => roundMoney(sum([...groups.values()].map((g) => g[of].toString())));
  return { rows, totals: figures(total('amount'), total('cost')) };
}

const plain = (x: string | { masked: string } | null) => (typeof x === 'string' ? x : null);

/** For the API's `...defineExport(salesExports)` and the worker's export job. */
export const salesExports: readonly ModuleExport[] = [
  exportOf(salesByExport, async (ctx, filter) => {
    const report = await salesBy(ctx, filter);
    return { next: null, items: [...report.rows, { name: 'Total', qty: null, ...report.totals }]
      .map((r) => ({ Name: r.name, Quantity: r.qty, Amount: r.amount, Cost: plain(r.cost), Profit: plain(r.profit) })) };
  }),
];
