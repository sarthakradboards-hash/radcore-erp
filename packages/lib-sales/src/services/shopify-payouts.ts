// A Shopify payout to the bank (M7-03, RAD-201; ADR-013 §8): the store's settlements account is emptied into the bank in one
// journal, the bank debited by what arrived, Shopify's fee as an expense, and the settlements account credited by both. Once by the
// payout's id. A payout that can't be booked as it stands (not in rupees, nothing arrived, the books refuse its date) is kept
// held with its reasons and books nothing.
// shortcut: the payout report is Shopify's own payout body, sent as a webhook; no CSV upload and no card-machine report yet.
import { channelPayouts, salesTx } from '@radcore/db/sales';
import { lockPeriod, moneyAccountRefusal, postManualJournal, systemAccountId } from '@radcore/lib-accounts';
import { dec, roundMoney, sum } from '@radcore/lib-common';
import { parseShopifyPayout } from '@radcore/lib-integrations';
import { AppError, defineSetting, type Ctx, type JobContract, today, type WebhookDelivery, webhookDelivery } from '@radcore/lib-platform';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { CHANNEL, type Reason } from './shopify-orders.ts';
import { SHOPIFY_ACCOUNT } from './shopify-payments.ts';

/** Where the store's payouts land: the seeded bank account while it's unset. */
export const SHOPIFY_BANK_ACCOUNT = defineSetting('sales.shopify_bank_account', z.uuid().nullable(), null, {
  label: 'Bank account for online store payouts',
  description: 'Where the online store pays out to. Unset, the seeded Bank account.',
  input: { kind: 'reference', record: 'account' },
  check: async (ctx, id) => (id === null ? null : moneyAccountRefusal(ctx, id)),
});

export const shopifyPayoutJob: JobContract<{ id: string }> = { name: 'sales.shopify-payout', principal: { kind: 'system', name: 'shopify-payouts',
  permissions: ['sales:write'] }, input: webhookDelivery };

/** The payout job (a Shopify payout, once paid): booked into the bank once, or held with its reasons. */
export async function takeShopifyPayout(ctx: Ctx, delivery: WebhookDelivery): Promise<void> {
  let p;
  try {
    p = parseShopifyPayout(delivery.payload);
  } catch {
    return;
  }
  if (!p.paid) return; // a payout still in flight moves no money yet
  await lockPeriod(ctx); // the period first, then the payout's row (ADR-006 §1)
  const tx = salesTx(ctx);
  const fee = roundMoney(sum(p.fees).toString());
  const net = roundMoney(p.net);
  const [fresh] = await tx.insert(channelPayouts).values({ channel: CHANNEL, externalId: p.externalId, paidOn: p.date, net, fee, status: 'held' })
    .onConflictDoNothing().returning({ id: channelPayouts.id });
  if (fresh === undefined) return; // a repeat of a payout already taken
  const reasons: Reason[] = [];
  if (p.currency !== 'INR') reasons.push({ code: 'currency', message: 'The payout is not in rupees: book it by hand' });
  if (!dec(net).gt(0)) reasons.push({ code: 'nothing_arrived', message: 'The payout paid nothing into the bank: book it by hand' });
  if (dec(fee).lt(0)) reasons.push({ code: 'negative_fee', message: 'The payout’s fees are negative: book it by hand' });
  if (p.date > today()) reasons.push({ code: 'date_in_future', message: 'The payout is dated in the future' });
  if (reasons.length === 0) {
    try {
      const entryId = await tx.transaction(async () => {
        const bank = ctx.settings.get(SHOPIFY_BANK_ACCOUNT) ?? await systemAccountId(ctx, 'bank');
        const settlements = ctx.settings.get(SHOPIFY_ACCOUNT) ?? await systemAccountId(ctx, 'shopify_settlements');
        const feeAccount = await systemAccountId(ctx, 'shopify_fees');
        const lines = [{ account: { id: bank }, debit: net }, ...(dec(fee).gt(0) ? [{ account: { id: feeAccount }, debit: fee }] : []),
          { account: { id: settlements }, credit: roundMoney(dec(net).plus(fee).toString()) }];
        return (await postManualJournal(ctx, { businessDate: p.date, reason: `Shopify payout ${p.externalId}`, lines })).id;
      });
      await tx.update(channelPayouts).set({ status: 'booked', entryId }).where(eq(channelPayouts.id, fresh.id));
      return;
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      reasons.push(...(e.issues.length > 0 ? e.issues.map((i) => ({ code: i.code, message: i.message })) : [{ code: e.code, message: e.message }]));
    }
  }
  await tx.update(channelPayouts).set({ holdReasons: reasons }).where(eq(channelPayouts.id, fresh.id));
}
