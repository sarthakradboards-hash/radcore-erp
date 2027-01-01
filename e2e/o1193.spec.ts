// Test round only (#1193): the customer's and the item's page on the record layout, editing in a dialog. Made-up data.
import { randomInt } from 'node:crypto';
import type { Page } from '@playwright/test';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { expect, test } from './fixtures.ts';
import { as, call, main, seedSales, sql } from './o3.ts';
import { stateFor } from './people.ts';
import { bothThemes, faults, LONG, r6 } from './rows.ts';
test.use({ actionTimeout: 15_000, expectedStatuses: [403, 404, 409, 422] });
test.describe.configure({ timeout: 300_000 });
const say = (what: string, v: unknown) => console.log(`O1193 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
// WebKit's own picture-taking adds an inline style the page's rules refuse, which the fixture would count as the page's error.
const shot = async (page: Page, name: string, fullPage = true) => { if (test.info().project.name !== 'webkit') await page.screenshot({ path: `e2e/shots/o1193-${name}-${test.info().project.name}.png`, fullPage }); };
const WIDTHS = [1366, 1280, 390, 320];
let s: Awaited<ReturnType<typeof seedSales>>, longParty = '', longItem = '';
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000); const first14 = `27AAACE${randomInt(1000, 9999)}F1Z`; s = await seedSales(browser, baseURL!, first14 + gstinCheckChar(first14));
  const c = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    longParty = (await call<{ id: string }>(c.request, 'post', '/parties', { name: `Bela ${r6} ${LONG}`, kinds: ['customer', 'dealer', 'supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: `9${randomInt(100_000_000, 999_999_999)}`, email: `accounts.receivable.${r6.toLowerCase()}@kalyanasundaram-sporting-goods.example`, addressLine1: 'Plot 14, Kalyanasundaram Industrial Estate', addressLine2: 'Behind the old weighbridge, Chakan road', city: 'Pune', pincode: '411001' })).id;
    const { id: categoryId } = await call<{ id: string }>(c.request, 'post', '/item-categories', { name: `Record goods ${r6}` });
    longItem = (await call<{ id: string }>(c.request, 'post', '/items', { sku: `RC-${r6}`, name: `Radboards Thunderbolt Long Range Dual Motor Edition with off-road tyres ${r6}`, categoryId, hsn: '8711', unit: 'NOS', barcode: `8${randomInt(100_000_000_000, 999_999_999_999)}`, serialised: false, hasChassis: false, purchasePrice: '45250.5' })).id;
  } finally { await c.close(); }
});
const edit = (p: Page) => main(p).getByRole('button', { name: 'Edit', exact: true }), dialog = (p: Page, name: string) => p.getByRole('dialog', { name });
const fact = (p: Page, term: string) => main(p).locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');
async function looks(page: Page, name: string, root = '#main') {
  for (const width of WIDTHS) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(250); const f = await faults(page, root); say(`${name}, ${width}`, f); expect.soft(f, `${name} at ${width}`).toEqual([]); await shot(page, `${name}-${width}`, root === '#main');
    if (width === 1366 || width === 390) { await bothThemes(page); await page.evaluate(() => { document.documentElement.dataset['theme'] = 'dark'; }); await shot(page, `${name}-${width}-dark`, root === '#main'); await page.evaluate(() => { document.documentElement.dataset['theme'] = 'light'; }); } }
  await page.setViewportSize({ width: 1366, height: 800 });
}
test.describe('admin', () => {
  test.use({ storageState: stateFor('admin') });
  test('the pages: a dealer with sales, a long supplier, an item', async ({ page }) => {
    for (const [name, path] of [['dealer', `/admin/parties/${s.dealerId}`], ['long-party', `/admin/parties/${longParty}`], ['item', `/admin/items/${longItem}`]] as const) {
      await page.goto(path); await expect(edit(page)).toBeVisible({ timeout: 30_000 }); await expect(main(page).getByText(/^Loading/)).toHaveCount(0); await looks(page, name); say(`${name}, words`, { badge: await main(page).locator('.kit-badge').first().innerText(), buttons: await main(page).getByRole('button').allInnerTexts(), tabs: await main(page).getByRole('tab').allInnerTexts(), headings: await main(page).getByRole('heading').allInnerTexts(), words: (await main(page).innerText()).replace(/\s+/g, ' ').slice(0, 900) });
      // Edit and the facts are in the first screen on a laptop, and every tab opens from the keyboard.
      await expect(edit(page)).toBeInViewport({ ratio: 1 }); const tabs = main(page).locator('.record-tabs').first().getByRole('tab'), n = await tabs.count(); await tabs.first().focus();
      for (let i = 0; i < n; i++) { if (i > 0) await page.keyboard.press('ArrowRight'); await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true'); await page.waitForTimeout(600); for (const width of [1366, 320]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(150); const f = await faults(page); say(`${name}, tab ${i}, ${width}`, f); expect.soft(f, `${name} tab ${i} at ${width}`).toEqual([]); } await shot(page, `${name}-tab${i}-320`); await page.setViewportSize({ width: 1366, height: 800 }); }
    }
  });
  test('Edit on a customer: by keyboard, asks before losing typing, refuses, saves, and hands the focus back', async ({ page }) => {
    await page.goto(`/admin/parties/${longParty}`); await edit(page).focus(); await page.keyboard.press('Enter'); const d = dialog(page, 'Change the party'); await expect(d).toBeVisible(); await looks(page, 'party-dialog', '[role="dialog"]'); expect(await d.evaluate((e) => e.contains(document.activeElement))).toBe(true);
    const city = d.locator('[name="city"]'); await city.fill('Nashik'); const asked: string[] = []; page.once('dialog', (x) => { asked.push(x.message()); void x.dismiss(); }); await page.keyboard.press('Escape'); await page.waitForTimeout(400); say('leaving half done', asked); expect(asked).toHaveLength(1); await expect(city).toHaveValue('Nashik');
    const phone = d.locator('[name="phone"]'); const was = await phone.inputValue(); await phone.fill('123'); await d.getByRole('button', { name: 'Save party' }).click(); await expect(phone).toHaveAttribute('aria-invalid', 'true'); await expect(phone).toBeFocused(); await phone.fill(was);
    await d.getByRole('button', { name: 'Save party' }).click(); await expect(d).toHaveCount(0); await expect(fact(page, 'Address')).toContainText('Nashik'); await expect(page.getByText('The party is saved').first()).toBeVisible(); await expect(edit(page)).toBeFocused();
    await edit(page).click(); await expect(dialog(page, 'Change the party').locator('[name="city"]')).toHaveValue('Nashik'); await page.keyboard.press('Escape'); await expect(d).toHaveCount(0); expect((await sql('select city from radcore.parties where id = $1', [longParty]))[0]).toEqual({ city: 'Nashik' });
  });
  test('Credit terms and switching a customer off and on', async ({ page }) => {
    await page.goto(`/admin/parties/${longParty}`); const open = main(page).getByRole('button', { name: 'Credit terms', exact: true }); await open.click(); const d = dialog(page, 'Credit terms'); await looks(page, 'credit-dialog', '[role="dialog"]');
    await d.locator('[name="creditDays"]').fill('30'); await d.locator('[name="creditLimit"]').fill('150000'); await d.getByRole('button', { name: 'Save credit terms' }).click(); await expect(d.locator('[name="reason"]')).toHaveAttribute('aria-invalid', 'true'); await d.locator('[name="reason"]').fill('E2E: agreed'); await d.getByRole('button', { name: 'Save credit terms' }).click(); await expect(d).toHaveCount(0); await expect(fact(page, 'Credit days')).toContainText('30'); await expect(main(page).getByText('₹1,50,000.00').first()).toBeVisible(); await expect(open).toBeFocused();
    const more = main(page).getByRole('button', { name: /^More/ }).first(); for (const [act, badge] of [['Switch off', /^switched off$/i], ['Switch back on', /^in use$/i]] as const) { await more.click(); await page.getByRole('menuitem', { name: act }).click(); const ask = page.getByRole('alertdialog').or(page.getByRole('dialog')); await expect(ask).toBeVisible(); await ask.getByRole('button', { name: act, exact: true }).click(); await expect(ask).toHaveCount(0); await expect(main(page).locator('.kit-badge').first()).toHaveText(badge); say(act, { badge: await main(page).locator('.kit-badge').first().innerText(), focus: await page.evaluate(() => (document.activeElement as HTMLElement).innerText.slice(0, 40)) }); await page.waitForTimeout(300); }
  });
  test('an item: Edit, and switching one off that is in stock asks again', async ({ page }) => {
    await page.goto(`/admin/items/${longItem}`); await edit(page).click(); const d = dialog(page, 'Change the item'); await looks(page, 'item-dialog', '[role="dialog"]'); await d.locator('[name="name"]').fill(''); await d.getByRole('button', { name: 'Save item' }).click(); await expect(d.locator('[name="name"]')).toHaveAttribute('aria-invalid', 'true'); await d.locator('[name="name"]').fill(`Renamed ${r6}`); await d.getByRole('button', { name: 'Save item' }).click(); await expect(d).toHaveCount(0); await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(new RegExp(`^Renamed ${r6}`)); await expect(edit(page)).toBeFocused();
    await page.goto(`/admin/items/${s.itemId}`); await main(page).getByRole('button', { name: /^More/ }).first().click(); await page.getByRole('menuitem', { name: 'Switch off' }).click(); const ask = page.getByRole('alertdialog').or(page.getByRole('dialog')); await ask.getByRole('button', { name: 'Switch off', exact: true }).click(); await expect(ask.getByText(/stock/i).first()).toBeVisible(); say('stock left', await ask.innerText()); await shot(page, 'item-switch-off', false); await expect(main(page).locator('.kit-badge').first()).toHaveText(/^in use$/i); await ask.getByRole('button', { name: 'Switch off', exact: true }).click(); await expect(ask).toHaveCount(0); await expect(main(page).locator('.kit-badge').first()).not.toHaveText(/^in use$/i);
  });
});
for (const role of ['owner', 'accounts', 'sales', 'counter', 'stores', 'service_head', 'technician']) test(`what ${role} sees on both pages`, async ({ page, baseURL }) => {
  await as(page, baseURL!, role); for (const [name, path] of [['customer', `/admin/parties/${s.dealerId}`], ['item', `/admin/items/${s.itemId}`]] as const) { await page.goto(path); await expect(main(page).getByRole('heading').first()).toBeVisible({ timeout: 30_000 }); await page.waitForTimeout(1200); const tabs = await main(page).getByRole('tab').allInnerTexts(), lists = await main(page).getByRole('tablist').count(); say(`${role}, ${name}`, { title: await main(page).getByRole('heading').first().innerText(), buttons: await main(page).getByRole('button').allInnerTexts(), tabs, refused: await main(page).getByText(/permission|don’t have|can’t see|not allowed/i).allInnerTexts() }); expect(lists === 0 || tabs.length > 0).toBe(true); for (const width of [1366, 320]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(150); expect.soft(await faults(page), `${role} ${name} ${width}`).toEqual([]); } await shot(page, `${role}-${name}-320`); await page.setViewportSize({ width: 1366, height: 800 }); }
});
