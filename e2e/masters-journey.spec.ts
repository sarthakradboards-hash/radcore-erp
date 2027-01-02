// RAD-101 (M2-17): the masters, end to end in a real browser, and costs hidden from roles that mustn't see them.
// An admin creates an item, a party and a price list; the maker can't approve their own list; another person does; then a
// role with cost:read and one without read the same item, list, search, stock, valuation report, audit trail and exports,
// on screen and in the API answers behind the pages. The books check ends each test (RAD-95, fixtures.ts).
// Not repeated here: creating masters from a document's picker (masters-picker), purchase prices on purchase pages
// (purchase-prices-hidden), the counter's default list (quick-bill, which owns sales.default_price_list: left alone here).
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import readXlsxFile from 'read-excel-file/node';
import { expect, test } from './fixtures.ts';
import { apiSession, changePerson, roleEmail, seedPerson, seedRole, type Person } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

const u = randomUUID().slice(0, 6).toUpperCase();
const SKU = `MJ-${u}`;
const ITEM = `Journey part ${u}`;
const PARTY = `Journey customer ${u}`;
const LIST = `Journey list ${u}`;
const PLACE = `Journey store ${u}`;
const CATEGORY = `Journey goods ${u}`;
// The cost is 64,321.50 a unit and two are in stock: 1,28,643.00. The selling rate is no cost and shows to everyone.
const COST = '64321.50';
const COSTS = /64,?321|1,?28,?643/;
// In an export, the cost as its own value: a made-up HSN (6506 + four digits) can hold the same five (65064321).
const COST_VALUE = /(?<![\d.])(?:64,?321|1,?28,?643)(?!\d)/;
const RATE = '71234.00';
const RATES = /71,?234/;
const WITH = 'masters_cost';
const WITHOUT = 'masters_no_cost';
const READS = ['session:read', 'items:read', 'stock:read', 'locations:read', 'reports:read', 'prices:read', 'parties:read', 'audit:read', 'masters:export'];
const origin = () => `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
const q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
const ids = { item: '', list: '', place: '' };
let maker: Person;
let withCost: Person;
let withoutCost: Person;

async function signedIn(page: Page, baseURL: string, who: Person): Promise<void> {
  const a = await apiSession(baseURL, who.email);
  await changePerson(page, (await a.storageState()).cookies);
  await a.dispose();
}
async function send(request: APIRequestContext, path: string, data: unknown): Promise<{ status: number; text: string }> {
  const res = await request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: origin() } });
  return { status: res.status(), text: await res.text() };
}
async function post<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const r = await send(request, path, data);
  expect(r.status, `post ${path}: ${r.text}`).toBe(200);
  return JSON.parse(r.text) as T;
}
/** A read as a page makes it: costs show only to a request that says it comes from a page (sec-fetch-site), as a browser's do. */
async function read(request: APIRequestContext, path: string, fromPage = true): Promise<string> {
  const res = await request.get(`/api${path}`, fromPage ? { headers: { 'sec-fetch-site': 'same-origin' } } : {});
  expect(res.status(), `get ${path}: ${await res.text()}`).toBe(200);
  return res.text();
}
/** An export started, waited for and downloaded: its bytes. */
async function exported(request: APIRequestContext, kind: string, filter: unknown): Promise<Buffer> {
  const { exportId } = await post<{ exportId: string }>(request, `/${kind}/exports`, { filter });
  await expect.poll(async () => (JSON.parse(await read(request, `/exports/${exportId}?input=${q({ id: exportId })}`)) as { status: string }).status, { timeout: 60_000 }).toBe('ready');
  const { url } = await post<{ url: string }>(request, `/exports/${exportId}/download`, { id: exportId });
  return Buffer.from(await (await fetch(url)).arrayBuffer());
}

test.beforeAll(async ({ baseURL }) => {
  await seedRole(WITH, 'E2E masters with cost', [...READS, 'cost:read']);
  await seedRole(WITHOUT, 'E2E masters without cost', READS);
  maker = await seedPerson('admin', { name: `E2E Maker ${u}` });
  withCost = await seedPerson(WITH, { name: `E2E Cost ${u}` });
  withoutCost = await seedPerson(WITHOUT, { name: `E2E NoCost ${u}` });
  const admin = await apiSession(baseURL!, (await seedPerson('admin')).email);
  try {
    await post(admin, '/item-categories', { name: CATEGORY });
    ids.place = (await post<{ id: string }>(admin, '/stock/locations', { code: `MJ${u}`, name: PLACE, kind: 'store' })).id;
  } finally {
    await admin.dispose();
  }
});

test('an admin creates an item, a party and a price list, and sends the list for approval', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, maker);

  await page.goto('/admin/items');
  await page.getByRole('button', { name: 'New item' }).click();
  const item = page.getByRole('dialog', { name: 'New item' });
  await item.getByLabel('SKU').fill(SKU);
  await item.getByLabel('Name', { exact: true }).fill(ITEM);
  await item.getByLabel('Category').selectOption({ label: CATEGORY });
  await item.getByLabel('HSN').fill('7318');
  await item.getByLabel('Unit').selectOption('NOS');
  await item.getByLabel('Purchase price (₹)').fill(COST);
  await item.getByRole('button', { name: 'New item' }).click();
  await page.waitForURL(/\/admin\/items\/[^/]+$/); // a new item opens on its own page
  ids.item = page.url().split('/').pop()!;
  await expect(page.getByRole('heading', { name: ITEM })).toBeVisible();

  await page.goto('/admin/parties');
  await page.getByRole('button', { name: 'New party' }).click();
  const party = page.getByRole('dialog', { name: 'New party' });
  await party.getByLabel('Name', { exact: true }).fill(PARTY);
  await party.getByRole('checkbox', { name: 'Customer' }).check();
  await party.getByLabel('State', { exact: true }).selectOption('29');
  await party.getByRole('button', { name: 'Save party' }).click();
  await page.waitForURL(/\/admin\/parties\/[^/]+$/); // a new party opens on its own page
  // The new party's heading has the keyboard, which the closed dialog would otherwise leave nowhere.
  await expect(page.getByRole('heading', { level: 1, name: PARTY })).toBeFocused();

  await page.goto('/admin/price-lists');
  await page.getByRole('button', { name: 'New price list' }).click();
  const made = page.getByRole('dialog', { name: 'New price list' });
  await made.getByLabel('Name').fill(LIST);
  await made.getByRole('button', { name: 'New price list' }).click();
  await expect(made).toBeHidden();
  await page.getByRole('link', { name: LIST }).click();
  await page.waitForURL(/\/admin\/price-lists\/[^/]+$/);
  ids.list = page.url().split('/').pop()!;
  await page.getByRole('combobox', { name: 'Item' }).fill(SKU);
  await page.getByRole('option', { name: new RegExp(SKU) }).click();
  await page.getByLabel(`Rate for ${ITEM}`).fill(RATE);
  await page.getByRole('button', { name: 'Set the rate' }).click();
  await expect(page.getByRole('row', { name: new RegExp(SKU) }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText(`${LIST} is sent`, { exact: false })).toBeAttached();
});

test('the maker cannot approve their own list; another person does, and the prices come into force', async ({ page, baseURL }) => {
  const mine = await apiSession(baseURL!, maker.email);
  try {
    const pending = JSON.parse(await read(mine, `/approvals/price-list?input=${q({ filter: {}, limit: 100 })}`)) as { items: { id: string; recordId: string }[] };
    const { draftId } = JSON.parse(await read(mine, `/price-lists/${ids.list}`)) as { draftId: string };
    const own = pending.items.find((p) => p.recordId === draftId)!;
    const { versionHash } = JSON.parse(await read(mine, `/approvals/price-list/${own.id}?input=${q({ id: own.id })}`)) as { versionHash: string };
    const refused = await send(mine, `/approvals/price-list/${own.id}/decision`, { id: own.id, decision: 'approve', versionHash });
    expect(refused.status, refused.text).toBeGreaterThanOrEqual(400);
    expect(refused.text).toContain('own_request');
  } finally {
    await mine.dispose();
  }
  // Still waiting after the refusal, and nothing in force.
  await signedIn(page, baseURL!, maker);
  await page.goto('/admin/price-lists');
  const row = page.getByRole('row', { name: new RegExp(LIST) });
  await expect(row).toContainText('None approved yet');
  await expect(row).toContainText('Waiting');

  // Someone else approves it, through the screen: the seeded owner, whose account is old enough to approve prices.
  await signedIn(page, baseURL!, { email: roleEmail('owner') } as Person);
  await page.goto('/admin/price-approvals');
  await page.getByRole('button', { name: new RegExp(`^Review ${LIST}`) }).click();
  await expect(page.getByRole('main')).toContainText(RATES);
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('The prices are approved')).toBeAttached();
  await page.goto('/admin/price-lists');
  await expect(page.getByRole('row', { name: new RegExp(LIST) })).toContainText('Since');
  await expect(page.getByRole('row', { name: new RegExp(LIST) })).toContainText('None');
});

test('stock is received, so the item has a value to hide', async () => {
  await openYearFor(indiaDate(new Date()));
  await receiveStock([{ itemId: ids.item, qty: '2', rate: COST }], ids.place, indiaDate(new Date()));
});

for (const [who, mayCost] of [['with cost:read', true], ['without cost:read', false]] as const) {
  test.describe(`a role ${who}`, () => {
    const person = () => (mayCost ? withCost : withoutCost);
    /** Every API answer that could hold a cost, read as this person: the item, the list, search, positions, the report, the audit trail. */
    const answers = async (api: APIRequestContext): Promise<Record<string, string>> => {
      const day = indiaDate(new Date());
      const filter = { search: SKU };
      return {
        item: await read(api, `/items/${ids.item}`),
        items: await read(api, `/items?input=${q({ filter, limit: 50 })}`),
        positions: await read(api, `/stock/positions?input=${q({ filter, limit: 50 })}`),
        valuation: await read(api, `/reports/stock-valuation?input=${q({ filter, limit: 50 })}`),
        audit: await read(api, `/admin/audit?input=${q({ filter: { occurred: { from: day, to: day }, tableName: 'items', recordId: ids.item }, limit: 50 })}`),
      };
    };

    test('the API answers show the cost, or only a mask', async ({ baseURL }) => {
      const api = await apiSession(baseURL!, person().email);
      try {
        const all = await answers(api);
        for (const name of ['item', 'items', 'positions', 'valuation', 'audit'] as const) {
          if (mayCost) expect(all[name], name).toMatch(COSTS);
          else expect(all[name], name).not.toMatch(COSTS);
        }
        if (!mayCost) expect(all['item']).toContain('"masked"');
        // A request that doesn't come from a page is shown no cost, whatever the role holds.
        expect(await read(api, `/items/${ids.item}`, false)).not.toMatch(COSTS);
        // The selling rate is no cost.
        const { inForce } = JSON.parse(await read(api, `/price-lists/${ids.list}`)) as { inForce: { versionId: string } };
        expect(await read(api, `/price-lists/versions/${inForce.versionId}/rates?input=${q({ filter: {}, limit: 50 })}`)).toMatch(RATES);
      } finally {
        await api.dispose();
      }
    });

    test('the pages show the cost, or "Hidden"', async ({ page, baseURL }) => {
      await signedIn(page, baseURL!, person());
      const pages: [string, string][] = [
        [`/admin/items/${ids.item}`, 'the item page'],
        ['/stock/on-hand', 'stock on hand'],
        ['/accounts/reports/stock-valuation', 'the stock valuation'],
      ];
      for (const [path, name] of pages) {
        await page.goto(path);
        if (path !== `/admin/items/${ids.item}`) {
          const box = page.getByRole('searchbox', { name: /SKU or name/ });
          await box.fill(SKU);
          await box.press('Enter');
        }
        const main = page.getByRole('main');
        await expect(main, name).toContainText(SKU);
        if (mayCost) await expect(main, name).toContainText(COSTS);
        else {
          await expect(main, name).not.toContainText(COSTS);
          await expect(main, name).toContainText('Hidden');
        }
      }
      // The items list and its search show no cost to anyone, and the item is found.
      await page.goto('/admin/items');
      await page.getByRole('searchbox', { name: /^Search/ }).fill(ITEM);
      await page.getByRole('searchbox', { name: /^Search/ }).press('Enter');
      await expect(page.getByRole('link', { name: SKU })).toBeVisible();
      await expect(page.getByRole('main')).not.toContainText(COSTS);
      // The audit trail's rows for the item: the price is in its values, or a mask.
      await page.goto('/admin/audit');
      await page.getByLabel('Kind of record').selectOption('items');
      await page.getByLabel('Record id').fill(ids.item);
      await page.getByRole('button', { name: 'Show', exact: true }).first().click();
      await expect(page.getByRole('main')).toContainText(`Item ${ITEM}`);
      if (mayCost) await expect(page.getByRole('main')).toContainText(COSTS);
      else await expect(page.getByRole('main')).not.toContainText(COSTS);
    });

    test('the exports hold the cost, or a mask', async ({ baseURL }) => {
      const api = await apiSession(baseURL!, person().email);
      try {
        const csv = (await exported(api, 'stock/stock-valuation', { search: SKU })).toString('utf8');
        expect(csv).toContain(SKU);
        if (mayCost) expect(csv).toMatch(COSTS);
        else expect(csv).not.toMatch(COST_VALUE);
        const book = await exported(api, 'platform/masters', {});
        const cells = (await readXlsxFile<unknown>(book)).flatMap((sheet) => sheet.data.flat().map(String));
        expect(cells.join('|')).toContain(SKU);
        if (mayCost) expect(cells.join('|')).toMatch(/64321/);
        else expect(cells.join('|')).not.toMatch(COST_VALUE);
      } finally {
        await api.dispose();
      }
    });
  });
}
