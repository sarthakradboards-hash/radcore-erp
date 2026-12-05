// RAD-199 (M7-04; RC-183; ADR-013 §6) on a real PostgreSQL: the stock pushed to the own Shopify store. A movement of a mapped
// item marks it; the minute job sets the available quantity (on hand at the chosen places) at the store's location, an absolute
// number; two quick movements make one push; a movement during the push keeps the mark; a failure keeps it and shows.
import { randomBytes, randomUUID } from 'node:crypto';
import { openFinancialYear } from '@radcore/lib-accounts';
import { quantityString, unitPriceString } from '@radcore/lib-common';
import { createSecrets, loadConfig, Settings, storeSecret, type Ctx, type Outbound, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addCategory, addItem, addPlace, channelStockStatusNow, mapChannelItemNow, shopifyPushJob, SHOPIFY_ADMIN_TOKEN, SHOPIFY_LOCATION, SHOPIFY_PLACES } from '@radcore/lib-stock';
import { testSettings } from '@radcore/test-helpers';
import type { OpenJob } from '../packages/lib-platform/src/jobs.ts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const STAFF: Principal = { kind: 'user', userId: randomUUID(), role: 'stores', permissions: ['items:write', 'locations:write', 'integrations:manage', 'items:read'] };
const q = (s: string) => quantityString().parse(s);
const tag = () => randomBytes(5).toString('hex').toUpperCase();
const SHOP = 'https://test-shop.myshopify.com';

describe.skipIf(!url || !superUrl)('Shopify stock push', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  const secrets = createSecrets(loadConfig(testSettings({ APP_ENV: 'ci', NODE_ENV: 'test', DATABASE_URL: url ?? '' }), 'api').secrets);
  const state = { places: '', location: '' };
  const settings = () => new Settings([{ key: SHOPIFY_PLACES.key, value: state.places }, { key: SHOPIFY_LOCATION.key, value: state.location }]);
  const as = <R>(fn: (ctx: Ctx) => Promise<R>, p: Principal = STAFF) => runInTransaction(db, WRITE, p, randomUUID(), (ctx) => fn({ ...ctx, settings: settings() }));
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
  const calls: { url: string; body: string }[] = [];
  const store = { answer: 200 };
  const outbound: Outbound = { request: async (u, init) => {
    const href = String(u);
    calls.push({ url: href, body: String(init?.body ?? '') });
    if (href.includes('/variants/')) return { status: 200, headers: {}, body: Buffer.from('{"variant":{"inventory_item_id":4242}}') } as never;
    return { status: store.answer, headers: {}, body: Buffer.from('{}') } as never;
  } };
  const job = shopifyPushJob({ secrets, origin: () => SHOP, outbound: () => outbound });
  const run = async () => {
    calls.length = 0;
    const open: OpenJob = (principal, jobId, work) => runInTransaction(db, WRITE, principal, `job-${jobId}`, (ctx) => work({ ...ctx, settings: settings() }));
    await job.handle({ input: null, by: 'system:schedule' }, randomUUID(), { open, load: async () => null, alert: async () => undefined });
    return calls.filter((c) => c.url.endsWith('set.json')).map((c) => JSON.parse(c.body) as { location_id: number; inventory_item_id: number; available: number });
  };
  const post = async (itemId: string, locationId: string, qty: string, dir: 'ins' | 'outs' = 'ins') => {
    const [{ id = '' } = {}] = dir === 'outs' ? await sql<{ id: string }>("select b.batch_id as id from radcore.stock_movement_batches b join radcore.stock_movements m on m.id = b.movement_id where m.item_id = $1 and m.location_id = $2 and m.direction = 'in' limit 1", [itemId, locationId]) : [];
    return as((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: '2026-11-15',
    ...(dir === 'ins' ? { ins: [{ itemId, locationId, qty: q(qty), rate: unitPriceString().parse('100'), batches: [{ batchNo: `B${tag()}`, qty: q(qty) }] }] }
      : { outs: [{ itemId, locationId, qty: q(qty), batches: [{ batchId: id, qty: q(qty) }], delivery: true }] }) }));
  };
  const dirty = async (itemId: string) => (await sql('select 1 from radcore.channel_stock_dirty where item_id = $1', [itemId])).length > 0;
  // An item mapped to its own store variant, and two places.
  async function setup() {
    const variant = String(randomBytes(6).readUIntBE(0, 6));
    return as(async (ctx) => {
      await openFinancialYear(ctx, '2026-11-15');
      const { id: categoryId } = await addCategory(ctx, { name: `Push ${tag()}` });
      const { id: itemId } = await addItem(ctx, { sku: `P-${tag()}`, name: 'Helmet', categoryId, hsn: '6506', unit: 'NOS', barcode: null, serialised: false, hasChassis: false });
      const a = (await addPlace(ctx, { code: `L${tag()}`, name: 'Online', kind: 'stores' })).id;
      const b = (await addPlace(ctx, { code: `L${tag()}`, name: 'Shop', kind: 'stores' })).id;
      const [ci] = await sql<{ id: string }>("insert into radcore.channel_items (channel, external_id, sku, title) values ('shopify', $1, $2, 'Helmet') returning id", [variant, `V-${tag()}`]);
      return { itemId, a, b, channelItemId: ci?.id ?? '', variant };
    });
  }

  beforeAll(async () => {
    const owner = createDatabase(su);
    await storeSecret((work) => runInTransaction(owner, WRITE, { kind: 'system', name: 'set-secret', permissions: [] }, randomUUID(), work), secrets, SHOPIFY_ADMIN_TOKEN, 'shpat_'.concat('x'.repeat(32)));
    state.location = '9988776655';
  });
  afterAll(async () => {
    await pool.end();
    await su.end();
  });

  it('pushes the on-hand at the chosen places once, however many movements, and clears the mark', async () => {
    const s = await setup();
    state.places = s.a;
    await as((ctx) => mapChannelItemNow(ctx, { id: s.channelItemId, itemId: s.itemId }));
    await post(s.itemId, s.a, '5');
    await post(s.itemId, s.a, '3');
    await post(s.itemId, s.b, '100'); // not an online place
    expect(await dirty(s.itemId)).toBe(true);
    const pushes = await run();
    expect(pushes).toContainEqual({ location_id: 9988776655, inventory_item_id: 4242, available: 8 });
    expect(await dirty(s.itemId)).toBe(false);
    expect((await run()).filter((p) => p.available === 8)).toHaveLength(0);
    await post(s.itemId, s.a, '2', 'outs');
    expect(await run()).toContainEqual({ location_id: 9988776655, inventory_item_id: 4242, available: 6 });
    expect((await as((ctx) => channelStockStatusNow(ctx))).lastPushAt).not.toBeNull();
  });

  it('pushes nothing while no places are chosen, and keeps the mark', async () => {
    const s = await setup();
    await as((ctx) => mapChannelItemNow(ctx, { id: s.channelItemId, itemId: s.itemId }));
    await post(s.itemId, s.a, '4');
    state.places = '';
    expect(await run()).toEqual([]);
    expect(await dirty(s.itemId)).toBe(true);
    state.places = s.a;
    expect(await run()).toContainEqual({ location_id: 9988776655, inventory_item_id: 4242, available: 4 });
  });

  it('keeps the mark and shows the failure when the store refuses, then clears it on the next good push', async () => {
    const s = await setup();
    state.places = s.a;
    await as((ctx) => mapChannelItemNow(ctx, { id: s.channelItemId, itemId: s.itemId }));
    await post(s.itemId, s.a, '7');
    store.answer = 500;
    await run();
    store.answer = 200;
    expect(await dirty(s.itemId)).toBe(true);
    const shown = (await as((ctx) => channelStockStatusNow(ctx))).failed.find((f) => f.itemId === s.itemId);
    expect(shown).toMatchObject({ name: 'Helmet', error: 'Shopify answered 500' });
    expect(shown?.sku).toMatch(/^P-/);
    await run();
    expect(await dirty(s.itemId)).toBe(false);
    expect((await as((ctx) => channelStockStatusNow(ctx))).failed.map((f) => f.itemId)).not.toContain(s.itemId);
  });

  it('does not clear a mark that a movement made again while the push was away', async () => {
    const s = await setup();
    state.places = s.a;
    await as((ctx) => mapChannelItemNow(ctx, { id: s.channelItemId, itemId: s.itemId }));
    await post(s.itemId, s.a, '1');
    const slow: Outbound = { request: async (u, init) => {
      if (String(u).endsWith('set.json')) await post(s.itemId, s.a, '1');
      return outbound.request(u, init);
    } };
    const racing = shopifyPushJob({ secrets, origin: () => SHOP, outbound: () => slow });
    const open: OpenJob = (principal, jobId, work) => runInTransaction(db, WRITE, principal, `job-${jobId}`, (ctx) => work({ ...ctx, settings: settings() }));
    await racing.handle({ input: null, by: 'system:schedule' }, randomUUID(), { open, load: async () => null, alert: async () => undefined });
    expect(await dirty(s.itemId)).toBe(true);
  });
  it('marks both places of a transfer, once each, and a mapping at the same moment as a movement both commit', async () => {
    const s = await setup();
    state.places = s.a;
    await as((ctx) => mapChannelItemNow(ctx, { id: s.channelItemId, itemId: s.itemId }));
    await post(s.itemId, s.a, '6');
    await run();
    expect(await dirty(s.itemId)).toBe(false);
    const [{ id: batchId = '' } = {}] = await sql<{ id: string }>('select b.batch_id as id from radcore.stock_movement_batches b join radcore.stock_movements m on m.id = b.movement_id where m.item_id = $1 limit 1', [s.itemId]);
    await as((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: '2026-11-15',
      transfers: [{ itemId: s.itemId, from: s.a, to: s.b, qty: q('2'), batches: [{ batchId, qty: q('2') }] }] }));
    expect((await sql<{ location_id: string }>('select location_id from radcore.channel_stock_dirty where item_id = $1', [s.itemId])).map((r) => r.location_id).sort())
      .toEqual([s.a, s.b].sort());
    // A second variant of the item mapped while the item moves at a counted place: neither transaction fails on the mark.
    await run();
    const [{ id: second = '' } = {}] = await sql<{ id: string }>("insert into radcore.channel_items (channel, external_id, sku, title) values ('shopify', $1, $2, 'Helmet') returning id",
      [String(randomBytes(6).readUIntBE(0, 6)), `V-${tag()}`]);
    await Promise.all([as((ctx) => mapChannelItemNow(ctx, { id: second, itemId: s.itemId })), post(s.itemId, s.a, '1')]);
    expect(await dirty(s.itemId)).toBe(true);
  });
});
