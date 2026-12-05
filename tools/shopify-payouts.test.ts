// RAD-201 (M7-03; ADR-013 §8) on a real PostgreSQL: a Shopify payout to the bank. One journal empties the settlements account into
// the bank, with Shopify's fee as an expense; once however often it is sent; one that can't be booked is held and books nothing.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { openFinancialYear } from '@radcore/lib-accounts';
import { Settings, type Ctx, type Principal, type WebhookDelivery } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { closeHeldPayoutNow, listHeldPayoutsNow, listOnlineOrdersNow, shopifyPayoutJob, takeShopifyPayout } from '@radcore/lib-sales';
import { closeHeldPayout, listHeldPayouts, listOnlineOrders } from '@radcore/lib-sales/contract';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const PAYOUTER: Principal = { kind: 'system', name: 'shopify-payouts', permissions: ['bank:reconcile'] };
const STAFF: Principal = { kind: 'user', userId: randomUUID(), role: 'accounts', permissions: ['company:write', 'sales:read'] };
const fixture = () => JSON.parse(readFileSync(new URL('../packages/lib-integrations/fixtures/shopify/payouts-paid.partial.json', import.meta.url), 'utf8')) as Record<string, unknown>;
const DAY = '2026-11-20';

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the Shopify payout tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('Shopify payouts', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, WRITE, p, randomUUID(), (ctx) => fn({ ...ctx, settings: new Settings([]) }));
  async function sql<T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      const { rows } = await c.query<T>(text, values);
      await c.query('commit');
      return rows;
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  }
  const stored = async (payload: string): Promise<WebhookDelivery> => {
    const deliveryId = randomUUID();
    const [row] = await sql<{ id: string }>(`insert into radcore.webhook_deliveries (source, delivery_id, body_sha256, payload)
      values ($1, $2, $3, $4) returning id`, ['POST /hooks/shopify/payouts-paid', deliveryId, createHash('sha256').update(`${deliveryId}${payload}`).digest('hex'), payload]);
    return { id: row?.id ?? '', source: 'POST /hooks/shopify/payouts-paid', deliveryId, payload };
  };
  const payout = (change: (p: Record<string, unknown>) => void = () => undefined) => {
    const p = fixture();
    p['id'] = String(randomBytes(6).readUIntBE(0, 6));
    p['date'] = DAY;
    change(p);
    return p;
  };
  const take = async (p: object) => as(PAYOUTER, async (ctx) => takeShopifyPayout(ctx, await stored(JSON.stringify(p))));
  const rows = (id: unknown) => sql<{ status: string; entry_id: string | null; hold_reasons: { code: string }[] }>(
    'select status, entry_id, hold_reasons from radcore.channel_payouts where external_id = $1', [String(id)]);

  beforeAll(async () => { await as(STAFF, (ctx) => openFinancialYear(ctx, DAY)); });
  afterAll(async () => {
    await pool.end();
    await su.end();
  });

  it('books a payout into the bank, the fee as an expense, out of Shopify settlements, once however often it is sent', async () => {
    const p = payout();
    await take(p);
    await take(p);
    const [r, ...rest] = await rows(p['id']);
    expect(rest).toHaveLength(0);
    expect(r?.status).toBe('booked');
    const lines = await sql<{ key: string; debit: string; credit: string }>(`select a.system_key as key, l.debit, l.credit from radcore.journal_lines l
      join radcore.accounts a on a.id = l.account_id where l.entry_id = $1 order by a.system_key`, [r?.entry_id]);
    expect(lines.map((l) => [l.key, l.debit, l.credit])).toEqual([['bank', '2300.00', '0.00'], ['shopify_fees', '60.00', '0.00'], ['shopify_settlements', '0.00', '2360.00']]);
  });

  it('books only under its own principal (bank:reconcile): the order webhook keys cannot', async () => {
    const SHOP: Principal = { kind: 'system', name: 'shopify-orders', permissions: ['sales:read', 'sales:write', 'parties:read', 'parties:write', 'items:read'] };
    const p = payout();
    await expect(as(SHOP, async (ctx) => takeShopifyPayout(ctx, await stored(JSON.stringify(p))))).rejects.toMatchObject({ code: 'forbidden' });
    expect(await rows(p['id'])).toHaveLength(0);
    expect(shopifyPayoutJob.principal).toMatchObject({ kind: 'system', permissions: ['bank:reconcile'] });
  });

  it('holds a payout that is not in rupees, one that is still in flight books nothing, and nothing is booked for either', async () => {
    const usd = payout((p) => { p['currency'] = 'USD'; });
    await take(usd);
    expect((await rows(usd['id']))[0]).toMatchObject({ status: 'held', entry_id: null, hold_reasons: [{ code: 'currency' }] });
    const pending = payout((p) => { p['status'] = 'in_transit'; });
    await take(pending);
    expect(await rows(pending['id'])).toHaveLength(0);
    const old = payout((p) => { p['date'] = '2019-01-01'; });
    await take(old);
    expect((await rows(old['id']))[0]).toMatchObject({ status: 'held', entry_id: null });
  });

  it('lists a held payout for accounts (bank:reconcile), never on the online orders list, until a person closes it', async () => {
    const usd = payout((p) => { p['currency'] = 'USD'; });
    await take(usd);
    const listed = async () => (await as(STAFF, (ctx) => listHeldPayoutsNow(ctx))).items.filter((i) => i.reference === String(usd['id']));
    const [entry] = await listed();
    expect(entry).toMatchObject({ channel: 'shopify', reasons: [{ code: 'currency' }] });
    // Who may see it and close it is the contract's: accounts' key, not the online orders reviewer's.
    expect([listHeldPayouts.perm, closeHeldPayout.perm]).toEqual(['bank:reconcile', 'bank:reconcile']);
    expect(listOnlineOrders.perm).toBe('online_orders:review');
    expect((await as(STAFF, (ctx) => listOnlineOrdersNow(ctx, {}))).items.filter((i) => i.label?.includes(String(usd['id'])))).toHaveLength(0);
    await as(STAFF, (ctx) => closeHeldPayoutNow(ctx, { id: entry?.id ?? '', reason: 'Booked by hand' }));
    expect((await rows(usd['id']))[0]).toMatchObject({ status: 'closed', entry_id: null });
    expect(await listed()).toHaveLength(0);
    await expect(as(STAFF, (ctx) => closeHeldPayoutNow(ctx, { id: entry?.id ?? '', reason: 'Again' }))).rejects.toMatchObject({ code: 'wrong_status' });
  });

  it('holds a payout with a negative amount or fee, with its reason, instead of failing the job', async () => {
    const owed = payout((p) => { p['amount'] = '-150.00'; });
    await take(owed);
    expect((await rows(owed['id']))[0]).toMatchObject({ status: 'held', entry_id: null, hold_reasons: [{ code: 'nothing_arrived' }] });
    // The held list answers with it: the route checks its output against the contract, which must take a negative amount.
    const listed = listHeldPayouts.output.parse(await as(STAFF, (ctx) => listHeldPayoutsNow(ctx)));
    expect(listed.items.find((i) => i.reference === String(owed['id']))?.net).toBe('-150.00');
    const refunded = payout((p) => { (p['summary'] as Record<string, string>)['adjustments_fee_amount'] = '-500.00'; });
    await take(refunded);
    expect((await rows(refunded['id']))[0]).toMatchObject({ status: 'held', entry_id: null, hold_reasons: [{ code: 'negative_fee' }] });
  });
});
