// Scratch (radcore-erp#1298): a view saved on a merged record's table leaves no customer name in the browser.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });
const R = randomUUID().slice(0, 6).toUpperCase();
const today = indiaDate(new Date());
const origin = () => `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
async function send<T>(api: APIRequestContext, path: string, data: unknown, method: 'post' | 'put' = 'post'): Promise<T> {
  const res = await api[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: origin() } });
  expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}
const kept0 = `Keptname ${R}`;
const twin0 = `Twinname ${R}`;
const KEY = 'radcore:fav:Quotes of this party';

/** Everything the page's own storage holds, keys and values. */
const held = async (page: Page) => [
  await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie])),
  JSON.stringify((await page.context().cookies()).map((c) => [c.name, decodeURIComponent(c.value)])),
].join(' ');
const savedIn = (page: Page) => page.evaluate((k) => localStorage.getItem(k), KEY);
async function save(page: Page, box: Locator): Promise<void> {
  await box.getByRole('button', { name: 'Favourites' }).click();
  await page.getByRole('menuitem', { name: 'Save current view' }).click();
  await expect(page.getByRole('menuitem')).toHaveCount(0);
}

test('a view saved on a merged record keeps no customer name in the browser', async ({ page, browserName }) => {
  await openYearFor(today);
  const r = page.request;
  const { id: categoryId } = await send<{ id: string }>(r, '/item-categories', { name: `Fav goods ${R}` });
  const { units } = (await (await r.get(`/api/units-of-measure?input=${encodeURIComponent('{}')}`)).json()) as { units: { code: string }[] };
  const item = await send<{ id: string }>(r, '/items', { sku: `FV-${R}`, name: `Fav item ${R}`, categoryId, hsn: '8471', unit: units[0]!.code,
    barcode: null, serialised: false, hasChassis: false, purchasePrice: '100' });
  const ids: string[] = [];
  for (const name of [kept0, twin0]) {
    const { id } = await send<{ id: string }>(r, '/parties', { name, kinds: ['customer'], gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
    ids.push(id);
    await send(r, '/sales/quotes', { partyId: id, businessDate: today, validUntil: null, notes: null, lines: [{ itemId: item.id, qty: '1', rate: '150', discountPercent: '0' }] });
  }
  await send(r, `/parties/${ids[1]!}/merge`, { id: ids[1], into: ids[0], reason: 'E2E: one customer' }, 'put');

  await page.goto(`/admin/parties/${ids[0]!}`);
  const own = page.locator('#main').getByRole('region', { name: 'History', exact: true });
  const also = page.locator('#main').getByRole('region', { name: `Also: ${twin0}` });
  await expect(also.getByRole('table', { name: `Quotes of ${twin0}, merged here` })).toBeVisible();
  const choices = (await also.getByLabel('Group by').locator('option').allTextContents()).filter((o) => o !== 'Nothing');
  console.log(`O2706 ${browserName} can group by ${JSON.stringify(choices)}`);
  await also.getByLabel('Group by').selectOption({ label: choices[0]! });
  await save(page, also);
  const all = await held(page);
  console.log(`O2706 ${browserName} saved ${await savedIn(page)}; all keys ${JSON.stringify(await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)]))}`);
  expect(await savedIn(page)).not.toBeNull();
  for (const name of [twin0, kept0, 'Twinname', 'Keptname']) expect(all).not.toContain(name);

  // It is still there, and works, after the page is opened again.
  await page.reload();
  await expect(also.getByLabel('Group by')).toHaveValue('');
  await also.getByRole('button', { name: 'Favourites' }).click();
  await page.getByRole('menuitem', { name: choices[0]!, exact: true }).click();
  await expect(also.getByLabel('Group by')).not.toHaveValue('');

  // Both tables keep their views under one name. Said, not judged: does saving on one lose what was just saved on the other?
  if (choices.length > 1) {
    await page.evaluate((k) => localStorage.removeItem(k), KEY);
    await page.reload();
    await own.getByLabel('Group by').selectOption({ label: choices[0]! });
    await also.getByLabel('Group by').selectOption({ label: choices[1]! });
    await save(page, own);
    await save(page, also);
    console.log(`O2706 ${browserName} both grouped, then both saved: ${await savedIn(page)}`);
  }
});
