// RAD-57 / #237 (auditor-2's SHOULD): /admin/audit shows a masked value as the kit's "Hidden", never as the server's
// JSON, to a viewer who may read the audit trail but not costs. No built-in role has audit:read without cost:read, so
// this seeds one. The unit test guards the helper; this guards the page's use of it, in a real browser.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSession, changePerson, seedPerson, seedRole, type Person } from './people.ts';

test.describe.configure({ mode: 'serial' });

const ROLE = 'audit_no_cost';
const R = randomUUID().slice(0, 6).toUpperCase();
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
let admin: Person;
let viewer: Person;
let api: APIRequestContext;
let itemId = '';

const send = (method: 'post' | 'patch', url: string, data: unknown) =>
  api[method](url, { headers: { 'idempotency-key': randomUUID() }, data });
async function signedIn(page: Page, baseURL: string, who: Person): Promise<void> {
  const a = await apiSession(baseURL, who.email);
  await changePerson(page, (await a.storageState()).cookies);
  await a.dispose();
}
async function itemRows(page: Page) {
  await page.goto('/admin/audit');
  await page.waitForFunction(() => Object.keys(document.querySelector('main') ?? {}).some((k) => k.startsWith('__reactFiber')));
  await page.getByRole('form').getByLabel('Kind of record').selectOption('items');
  await page.getByRole('form').getByLabel('Record id').fill(itemId);
  await page.getByRole('form').getByRole('button', { name: 'Show' }).click();
  // Not by the id's text: the trail names the record, or says only "an item".
  return page.locator('tr[data-row]');
}

test.beforeAll(async ({ baseURL }) => {
  await seedRole(ROLE, 'E2E audit, no cost', ['session:read', 'audit:read']);
  admin = await seedPerson('admin', { name: `E2E Admin ${R}` });
  viewer = await seedPerson(ROLE, { name: `E2E Viewer ${R}` });
  api = await apiSession(baseURL!, admin.email);
  const category = await send('post', '/api/item-categories', { name: `E2E cat ${R}` });
  expect(category.status(), await category.text()).toBe(200);
  const units = ((await (await api.get('/api/units-of-measure?input=%7B%7D')).json()) as { units: { code: string }[] }).units;
  const item = await send('post', '/api/items', { sku: `E2E-${R}-AUD`, name: `E2E audit item ${R}`, categoryId: ((await category.json()) as { id: string }).id,
    hsn: '8471', unit: units[0]!.code, barcode: null, serialised: false, hasChassis: false, purchasePrice: '1250.50' });
  expect(item.status(), await item.text()).toBe(200);
  itemId = ((await item.json()) as { id: string }).id;
  const change = await send('patch', `/api/items/${itemId}`, { purchasePrice: '1300' });
  expect(change.status(), await change.text()).toBe(200);
});
test.afterAll(async () => { await api?.dispose(); });

test('without cost:read the audit trail shows a price as "Hidden", never as the server\'s JSON or the value', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, viewer);
  const rows = await itemRows(page);
  await expect(rows).toHaveCount(2); // the insert and the price change
  const change = rows.filter({ hasText: 'Changed' });
  await expect(change).toContainText('Purchase price');
  await expect(change.locator('dd').filter({ hasText: '→' })).toContainText(/Hidden.*→.*Hidden/s);
  await expect(rows.filter({ hasText: 'Added' })).toContainText('Hidden');
  // Ids out, and this run's tag (it's in the item's SKU and name): either can hold digits like 1300 (auditor's NIT).
  // textContent, so the folded fields are read too.
  const text = (await rows.allTextContents()).join('\n').replace(UUID, '<id>').replaceAll(R, '<run>');
  expect(text).not.toMatch(/1,?250|1,?300/);
  expect(text).not.toContain('masked');
  await expectAccessible(page);
});

test('with cost:read the same rows show the values', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, admin);
  const change = (await itemRows(page)).filter({ hasText: 'Changed' });
  await expect(change).toContainText(/1,250\.50\s*→\s*₹1,300\.00/);
  await expect(change).not.toContainText('Hidden');
});

for (const width of [320, 390]) test(`at ${width} px the filters fold behind "Filters", and still filter once opened`, async ({ page, baseURL }) => {
  await page.setViewportSize({ width, height: 640 });
  await signedIn(page, baseURL!, admin);
  await page.goto('/admin/audit');
  await page.waitForFunction(() => Object.keys(document.querySelector('main') ?? {}).some((k) => k.startsWith('__reactFiber')));
  const kind = page.getByRole('form').getByLabel('Kind of record');
  await expect(kind).toBeHidden();
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await kind.selectOption('items');
  await page.getByRole('form').getByLabel('Record id').fill(itemId);
  await page.getByRole('form').getByRole('button', { name: 'Show' }).click();
  await expect(page.locator('tr[data-row]')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Filters (on)' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  // The opened filters have the whole bar, not one of its two columns.
  for (const box of [kind, page.getByRole('form').getByLabel('From')]) expect((await box.boundingBox())!.width).toBeGreaterThan(width * 0.6);
  await expectAccessible(page);
});

for (const width of [1280, 1366]) test(`at ${width} px the filters take two rows at most, and no label lies over its box, on either tab`, async ({ page, baseURL }) => {
  await page.setViewportSize({ width, height: 768 });
  await signedIn(page, baseURL!, admin);
  await page.goto('/admin/audit');
  await page.waitForFunction(() => Object.keys(document.querySelector('main') ?? {}).some((k) => k.startsWith('__reactFiber')));
  // The open tab's own boxes: the other tab stays in the page, hidden, with its own "Changed by".
  const panel = page.getByRole('tabpanel');
  // "Changed by" starts the filters' first row, level with the form's first box, however the form wraps.
  // Both in one reading, and again until they agree: the filters still move while the page settles.
  const pair = panel.getByLabel('Changed by', { exact: true }).or(panel.getByLabel('Change', { exact: true }));
  await expect(pair).toHaveCount(2);
  await expect.poll(() => pair.evaluateAll(([a, b]) => Math.abs(a!.getBoundingClientRect().y - b!.getBoundingClientRect().y))).toBeLessThan(2);
  const high = async (name: string) => (await panel.getByLabel(name, { exact: true }).boundingBox())!.height;
  for (const name of ['Changed by', 'Record id', 'From']) expect(Math.abs(await high(name) - await high('Change')), name).toBeLessThan(2);
  // The list is not pushed off the screen: two rows of tools above it, and the first record in the upper two thirds.
  // The row filter's label also holds its hidden hint, so that one is found by its role.
  const box = async (name: string) => (await (name === 'Filter these rows' ? panel.getByRole('searchbox', { name: /Filter these rows/ })
    : panel.getByLabel(name, { exact: true })).boundingBox())!;
  // By the boxes' lower edges: a new row is one more than a box's half below the last.
  const lows: number[] = [];
  for (const name of ['Filter these rows', 'Changed by', 'Change', 'Kind of record', 'Record id', 'From', 'To', 'Group by']) {
    const { y, height } = await box(name);
    lows.push(y + height);
  }
  expect(lows.toSorted((a, b) => a - b).filter((low, i, all) => i === 0 || low - all[i - 1]! > 20).length).toBeLessThanOrEqual(2);
  expect((await page.locator('tr[data-row]').first().boundingBox())!.y).toBeLessThan(512);
  for (const tab of ['Changes', 'Security events']) {
    await page.getByRole('tab', { name: tab }).click();
    for (const name of ['From', 'To']) {
      const box = page.getByRole('form').getByLabel(name, { exact: true });
      const [label, input] = [await box.locator('xpath=..').locator('label').boundingBox(), await box.boundingBox()];
      expect(label!.y + label!.height, `${tab}: ${name}`).toBeLessThanOrEqual(input!.y + 1);
    }
  }
});
