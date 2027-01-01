// Test round only, never merged (RAD-278, #1156, D-001 slice 1): an item's weight in kg. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, changePerson, seedPerson, seedRole, stateFor } from './people.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000, expectedStatuses: [400, 422] });
test.describe.configure({ mode: 'default', timeout: 180_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), BAD = 'Write one unit’s weight in kilograms, more than 0, with up to 3 decimals', CAT = `Weight goods ${u}`;
const N = (what: string, v: unknown) => console.log(`VK ${test.info().project.name} ${what} => ${JSON.stringify(v)}`), flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const send = (r: APIRequestContext, method: 'post' | 'patch', path: string, data: unknown) => r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } });
const main = (page: Page) => page.locator('#main'), box = (at: Locator | Page) => at.getByLabel('Weight (kg)', { exact: true });
const says = (page: Page) => page.evaluate(() => [...document.querySelectorAll('#main dl dt')].find((x) => x.textContent === 'Weight (kg)')?.nextElementSibling?.textContent ?? 'no such row');
const stored = async (r: APIRequestContext, i: string) => { const res = await r.get(`/api/items/${i}?input=${encodeURIComponent(JSON.stringify({ id: i }))}`); expect(res.status()).toBe(200); return ((await res.json()) as { weightKg: string | null }).weightKg; };
const fits = async (page: Page, what: string) => { for (const width of [1366, 768, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} at ${width}`).toBeLessThanOrEqual(0); if (width === 1366 || width === 320) await expectAccessible(page); } await page.setViewportSize({ width: 1366, height: 800 }); };
const fill = async (d: Locator, sku: string) => { await d.getByLabel('SKU', { exact: true }).fill(sku); await d.getByLabel('Name', { exact: true }).fill(`Weighed ${sku}`); await d.getByLabel('Category').selectOption({ label: CAT }); await d.getByLabel(/^HSN/).fill('9503'); await d.getByLabel('Unit', { exact: true }).selectOption('NOS'); };
test.beforeAll(async ({ browser, baseURL }) => { const c = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }); try { expect((await send(c.request, 'post', '/item-categories', { name: CAT })).status()).toBe(200); } finally { await c.close(); } });

test('k1 a new item takes a weight or none, and its page says it', async ({ page, request }) => {
  await page.goto('/admin/items'); await page.getByRole('button', { name: 'New item' }).click(); const d = page.getByRole('dialog', { name: 'New item' }); await fill(d, `WA-${u}`); await expect(box(d)).toHaveValue(''); await expect(d).toContainText('Optional. One unit’s weight, used to share freight over what came in a shipment.'); await fits(page, 'the new item dialog');
  for (const bad of ['0', '0.000', '-2', '1.2345', '12,5', 'heavy', '1234567']) { await box(d).fill(bad); await d.getByRole('button', { name: 'New item' }).click(); await expect(d, bad).toContainText(BAD); await expect(box(d), bad).toHaveAttribute('aria-invalid', 'true'); }
  await box(d).fill(' 12.5 '); await d.getByRole('button', { name: 'New item' }).click(); await expect(page).toHaveURL(/\/admin\/items\/[0-9a-f-]{36}$/); await expect.poll(() => says(page)).toBe('12.5'); const at = page.url().split('/').pop()!; expect(await stored(request, at)).toBe('12.500'); await fits(page, 'the item page');
  await page.goto('/admin/items'); await page.getByRole('button', { name: 'New item' }).click(); await fill(d, `WB-${u}`); await d.getByRole('button', { name: 'New item' }).click(); await expect(page).toHaveURL(/\/admin\/items\/[0-9a-f-]{36}$/); await expect.poll(() => says(page)).toBe('None'); expect(await stored(request, page.url().split('/').pop()!)).toBeNull();
});
test('k2 the weight is changed, kept when something else is saved, and cleared; someone who only reads sees it', async ({ page, request, baseURL }) => {
  const cats = (await (await request.get(`/api/item-categories?input=${encodeURIComponent('{}')}`)).json()) as { categories: { id: string; name: string }[] }, made = await send(request, 'post', '/items', { sku: `WC-${u}`, name: `Weighed WC-${u}`, categoryId: cats.categories.find((c) => c.name === CAT)!.id, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false }); expect(made.status(), await made.text()).toBe(200); const { id } = (await made.json()) as { id: string };
  const save = async () => { await page.getByRole('button', { name: 'Save item' }).click(); await expect(page.getByText('The item is saved').first()).toBeAttached(); };
  await page.goto(`/admin/items/${id}`); await expect.poll(() => says(page)).toBe('None'); await box(page).fill('0'); await page.getByRole('button', { name: 'Save item' }).click(); await expect(main(page)).toContainText(BAD); expect(await stored(request, id)).toBeNull();
  for (const [typed, shown, kept] of [['0.05', '0.05', '0.050'], ['999999.999', '999999.999', '999999.999'], ['30', '30', '30.000']] as const) { await box(page).fill(typed); await save(); await expect.poll(() => says(page)).toBe(shown); await expect(box(page)).toHaveValue(shown); expect(await stored(request, id)).toBe(kept); }
  await page.getByLabel('Name', { exact: true }).fill(`Renamed ${u}`); await save(); await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Renamed ${u}`); expect(await stored(request, id)).toBe('30.000');
  const role = `vk_reader_${u.toLowerCase().replace(/\d/g, (x) => 'ghijklmnop'[Number(x)]!)}`; await seedRole(role, `E2E item reader ${u}`, ['session:read', 'items:read']); const s = await apiSignIn(baseURL!, (await seedPerson(role)).email), cookies = (await s.storageState()).cookies; await s.dispose();
  await box(page).fill(''); await save(); await expect.poll(() => says(page)).toBe('None'); expect(await stored(request, id)).toBeNull(); await box(page).fill('7.25'); await save(); await expect.poll(() => says(page)).toBe('7.25');
  await changePerson(page, cookies); await page.goto(`/admin/items/${id}`); await expect.poll(() => says(page)).toBe('7.25'); await expect(box(page)).toHaveCount(0); N('someone who only reads', flat(await main(page).innerText()).slice(0, 260)); await fits(page, 'read only');
});
