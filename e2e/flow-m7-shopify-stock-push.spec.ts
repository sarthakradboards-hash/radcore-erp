// RAD-199 (M7-04; ADR-013 §6, RC-183): the stock pushed to the own Shopify store. A mapped item's stock in the chosen place is
// pushed by the worker's minute job, read here from the fake outside world's recording (ADR-013 §9, no real shop): a receipt
// leads to one push with the new number, and two quick movements make one push. Synthetic ids and a token made for the run.
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { type APIRequestContext, type BrowserContext } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { createSecrets, storeSecret } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.describe.configure({ mode: 'serial', timeout: 300_000 });
test.use({ storageState: stateFor('admin') });

const R = randomUUID().slice(0, 6).toUpperCase();
const ORIGIN = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
const SEED_URL = process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e';
const LOG = join(tmpdir(), `radcore-fake-outside-${process.env['E2E_API_PORT'] ?? '3101'}.log`);
const VARIANT = String(randomBytes(6).readUIntBE(0, 6));
const LOCATION = '5566778899';
let seeded: APIRequestContext;
let adminContext: BrowserContext;
const ids = { item: '', place: '' };

async function send<T>(method: 'post' | 'put', path: string, data: unknown): Promise<T> {
  const res = await seeded[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: ORIGIN } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}
/** What the store was sent for this run's variant, in order: the quantities set. */
const pushed = (): number[] => (existsSync(LOG) ? readFileSync(LOG, 'utf8').split('\n').filter((l) => l !== '') : [])
  .map((l) => JSON.parse(l) as { url: string; body: string | null })
  .filter((c) => c.url.endsWith('/inventory_levels/set.json') && c.body !== null)
  .map((c) => JSON.parse(c.body!) as { location_id: number; inventory_item_id: number; available: number })
  .filter((b) => String(b.inventory_item_id) === VARIANT && String(b.location_id) === LOCATION).map((b) => b.available)
  .filter((n) => n !== 0); // the map's own mark may push an empty item first

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  adminContext = admin;
  seeded = admin.request;
  const env = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8'));
  const pool = new pg.Pool({ connectionString: SEED_URL, max: 1 });
  try {
    const db = createDatabase(pool);
    await storeSecret((work) => runInTransaction(db, { readOnly: false, isolation: 'read committed' }, { kind: 'system', name: 'set-secret', permissions: [] }, randomUUID(), work),
      createSecrets({ kmsKeyId: env['SECRETS_KMS_KEY_ID'] ?? null, localKey: env['SECRETS_LOCAL_KEY'] ?? null }), 'sales.shopify_admin_token', `shpat_${randomBytes(20).toString('hex')}`);
    await openYearFor(indiaDate(new Date()));
    const { id: categoryId } = await send<{ id: string }>('post', '/item-categories', { name: `E2E push ${R}` });
    const { units } = (await (await seeded.get(`/api/units-of-measure?input=${encodeURIComponent('{}')}`)).json()) as { units: { code: string }[] };
    ids.item = (await send<{ id: string }>('post', '/items', { sku: `E2E-PUSH-${R}`, name: `E2E push helmet ${R}`, categoryId, hsn: '6506', unit: units[0]!.code,
      barcode: null, serialised: false, hasChassis: false, purchasePrice: '1' })).id;
    ids.place = (await send<{ id: string }>('post', '/stock/locations', { code: `EP${R}`, name: `E2E online ${R}`, kind: 'stores', partyId: null })).id;
    // The store's variant, seen as the item map has it (one the intake noted), then mapped by a person.
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:e2e'");
      await c.query("insert into radcore.channel_items (channel, external_id, sku, title) values ('shopify', $1, $2, 'E2E variant')", [VARIANT, `E2E-PUSH-${R}`]);
      await c.query('commit');
    } finally {
      c.release();
    }
    const { rows } = await pool.query<{ id: string }>('select id from radcore.channel_items where external_id = $1', [VARIANT]);
    for (const [key, value] of [['sales.shopify_shop_domain', 'e2e-shop.myshopify.com'], ['stock.shopify_location_id', LOCATION], ['stock.shopify_places', ids.place]] as const) {
      await send('put', `/settings/${key}`, { key, value, reason: 'E2E: the store push' });
    }
    await send('put', `/stock/channel-items/${rows[0]!.id}`, { id: rows[0]!.id, itemId: ids.item });
  } finally {
    await pool.end();
  }
});
// The context a spec makes in beforeAll is closed here, or a later spec in the same worker finds it dead.
test.afterAll(async () => { await adminContext?.close(); });

test('a receipt of a mapped item leads to one push with the new number, and two quick movements make one push', async () => {
  const date = indiaDate(new Date());
  await receiveStock([{ itemId: ids.item, qty: '5', rate: '100' }], ids.place, date);
  await expect.poll(pushed, { timeout: 120_000, intervals: [2_000] }).toEqual([5]);
  await receiveStock([{ itemId: ids.item, qty: '3', rate: '100' }], ids.place, date);
  await receiveStock([{ itemId: ids.item, qty: '4', rate: '100' }], ids.place, date);
  await expect.poll(pushed, { timeout: 120_000, intervals: [2_000] }).toEqual([5, 12]);
  // Nothing more is pushed while nothing moves: the next minute's run finds no mark.
  await new Promise((r) => setTimeout(r, 70_000));
  expect(pushed()).toEqual([5, 12]);
});

test('the Integrations screen shows when stock was last sent to the online store', async ({ page }) => {
  await page.goto('/admin/integrations');
  await expect(page.getByRole('heading', { level: 2, name: 'Stock sent to the online store' })).toBeVisible();
  await expect(page.getByText(/^Last sent: (?!None yet)/)).toBeVisible();
  await expectAccessible(page);
});
