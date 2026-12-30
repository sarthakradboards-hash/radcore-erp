// Test round only, never merged (RAD-277, #880): Back and Forward from a half-filled form. Made-up data.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { main, sql } from './o3.ts';
import { BUYER, ids, item, seed, toPayment } from './o250.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 20_000, expectedStatuses: [409, 500] });
const N = (what: string, v: unknown) => console.log(`V880 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!); });
const ASK = 'confirm:Leave without saving? What you typed will be lost.';
function answers(page: Page) { const a = { yes: false, asked: [] as string[] }; page.on('dialog', (d) => { a.asked.push(`${d.type()}:${d.message()}`); void (a.yes ? d.accept() : d.dismiss()); }); return a; }
const settled = async (p: Page) => { await expect(main(p).locator('h1').first()).toBeVisible({ timeout: 20_000 }); await expect(p.locator('.kit-skeleton').filter({ visible: true })).toHaveCount(0, { timeout: 20_000 }); await p.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined); };
const at = (p: Page) => new URL(p.url()).pathname;
/** The browser's own step, not awaited: a refused one never finishes. */
const step = async (p: Page, by: -1 | 1) => { await p.evaluate((n) => { setTimeout(() => history.go(n), 0); }, by); await p.waitForTimeout(1200); };
const able = (p: Page) => p.evaluate(() => 'navigation' in window && !navigator.vendor.startsWith('Apple')); // WebKit is left out on purpose (leave-guard.ts)
/** By a link in the app, so Back stays within one page load. */
const follow = async (p: Page, list: string, href: string) => { await p.goto(list); await settled(p); await main(p).locator(`a[href="${href}"]`).filter({ visible: true }).first().click(); await expect.poll(() => at(p)).toBe(href); await settled(p); };
const box = (p: Page) => main(p).locator(p.url().includes('/crm/leads') ? '.kit-form input[name="name"]' : '.kit-form textarea').filter({ visible: true }).first();
const type = async (p: Page, text = 'Half typed') => { await box(p).click(); await p.keyboard.type(text); await expect(box(p)).toHaveValue(text); };
for (const [list, href] of [['/sales/quotes', '/sales/quotes/new'], ['/purchases/orders', '/purchases/orders/new'], ['/accounts/journal', '/accounts/journal/new'], ['/crm/leads', '/crm/leads/new']] as const) test(`880-1 ${href}: Back asks only when something is typed, once, and does as told`, async ({ page }) => {
  const a = answers(page); await follow(page, list, href); const can = await able(page); N('the browser can refuse Back', can);
  await step(page, -1); expect(at(page)).toBe(list); expect(a.asked).toEqual([]);
  await follow(page, list, href); await type(page); await step(page, -1);
  if (!can) { N(`${href} went back unasked`, { at: at(page), asked: a.asked }); expect(a.asked).toEqual([]); expect(at(page)).toBe(list); return; }
  expect(a.asked).toEqual([ASK]); expect(at(page)).toBe(href); await expect(box(page)).toHaveValue('Half typed'); await settled(page); await expect(box(page)).toHaveValue('Half typed');
  // Still usable after a refusal: more typing, and asked again.
  a.asked.length = 0; await box(page).click(); await page.keyboard.press('End'); await page.keyboard.type(' more'); await step(page, -1); expect(a.asked).toEqual([ASK]); expect(at(page)).toBe(href); await expect(box(page)).toHaveValue('Half typed more');
  a.asked.length = 0; a.yes = true; await box(page).click(); await step(page, -1); expect(a.asked).toEqual([ASK]); expect(at(page)).toBe(list); await settled(page);
  // Forward opens a blank form and asks nothing.
  a.asked.length = 0; await step(page, 1); expect(at(page)).toBe(href); await settled(page); expect(a.asked).toEqual([]); await expect(box(page)).toHaveValue('');
});
test('880-2 Forward asks too', async ({ page }) => {
  const a = answers(page); await follow(page, '/sales/quotes', '/sales/quotes/new'); await page.getByRole('navigation', { name: 'You are here' }).getByRole('link', { name: 'Quotes', exact: true }).click(); await expect.poll(() => at(page)).toBe('/sales/quotes'); await settled(page);
  await step(page, -1); expect(at(page)).toBe('/sales/quotes/new'); await settled(page); await type(page); await step(page, 1); const can = await able(page);
  if (can) { expect(a.asked).toEqual([ASK]); expect(at(page)).toBe('/sales/quotes/new'); await expect(box(page)).toHaveValue('Half typed'); } else { expect(a.asked).toEqual([]); expect(at(page)).toBe('/sales/quotes'); }
});
test('880-3 a form opened by its address: Back to another page load asks once, not twice', async ({ page }) => {
  const a = answers(page); await page.goto('/sales/quotes'); await settled(page); await page.goto('/sales/quotes/new'); await settled(page); await type(page); await step(page, -1);
  N('Back over a page load asked', { asked: a.asked, at: at(page) }); expect(a.asked).toHaveLength(1); expect(at(page)).toBe('/sales/quotes/new'); await expect(box(page)).toHaveValue('Half typed');
  a.asked.length = 0; a.yes = true; await box(page).click(); await step(page, -1); N('and when told to leave', { asked: a.asked, at: at(page) }); await expect.poll(() => at(page)).toBe('/sales/quotes'); expect(a.asked).toHaveLength(1);
});
test('880-4 a saved form and a filter never ask; a dialog does', async ({ page }) => {
  const a = answers(page); await follow(page, '/crm/leads', '/crm/leads/new'); await page.goto('/admin/parties'); await settled(page);
  await main(page).locator('tbody a').filter({ hasNotText: 'Counter customer' }).first().click(); await expect.poll(() => at(page)).toMatch(/\/admin\/parties\/[0-9a-f-]{36}$/); await settled(page); const city = main(page).getByLabel('City', { exact: true }); await city.click(); await city.fill(`Pune ${Date.now() % 1000}`);
  await page.getByRole('button', { name: 'Save party' }).click(); await expect(page.getByText('The party is saved').first()).toBeAttached(); await settled(page); await step(page, -1); expect(a.asked).toEqual([]); expect(at(page)).toBe('/admin/parties'); await settled(page);
  await page.goto('/sales/quotes'); await settled(page); await page.locator('header .shell-apps').click(); await settled(page); await step(page, -1); await settled(page);
  await page.goto('/accounts/payments'); await settled(page); await page.goto('/accounts/journal'); await settled(page); const dates = main(page).locator('.kit-filter input, .kit-search input').filter({ visible: true }).first(); await dates.click(); await page.keyboard.type('12'); await step(page, -1); expect(a.asked).toEqual([]);
  // A dialog with typing in it, on a page reached in the app.
  await page.goto('/sales/quotes'); await settled(page); await page.goto('/admin/parties'); await settled(page); await main(page).locator('tbody a').filter({ hasNotText: 'Counter customer' }).first().click(); await expect.poll(() => at(page)).not.toBe('/admin/parties'); await settled(page); await page.getByRole('navigation', { name: 'You are here' }).getByRole('link', { name: 'Parties', exact: true }).click(); await expect.poll(() => at(page)).toBe('/admin/parties'); await settled(page);
  await page.getByRole('button', { name: 'New party' }).click(); const name = page.getByRole('dialog').getByLabel('Name', { exact: true }); await name.click(); await page.keyboard.type('Half typed'); await step(page, -1);
  N('Back over a dialog', { asked: a.asked, at: at(page) }); if (await able(page)) { expect(a.asked).toEqual([ASK]); await expect(name).toHaveValue('Half typed'); expect(at(page)).toBe('/admin/parties'); }
});
test('880-5 Quick bill: going on to the payment is not a save, so leaving still asks', async ({ page }) => {
  const a = answers(page); await toPayment(page); expect(a.asked).toEqual([]);
  await page.locator('header .shell-apps').click(); await expect.poll(() => a.asked).toEqual([ASK]); expect(at(page)).toBe('/sales/quick-bill');
});
test('880-6 a second Back with no click between', async ({ page }) => {
  const a = answers(page); await follow(page, '/sales/quotes', '/sales/quotes/new'); if (!(await able(page))) return; await type(page); await step(page, -1); await step(page, -1); N('two Backs in a row', { asked: a.asked, at: at(page) });
});
test('880-7 told to stay, then to leave: Back lands on the page just before the form', async ({ page }) => {
  const a = answers(page); await page.goto('/sales/orders'); await settled(page); await follow(page, '/sales/quotes', '/sales/quotes/new'); await type(page);
  await step(page, -1); N('after staying', { asked: a.asked, at: at(page) }); if (!(await able(page))) { expect(a.asked).toEqual([]); expect(at(page)).toBe('/sales/quotes'); await settled(page); await step(page, -1); expect(at(page)).toBe('/sales/orders'); return; } expect(at(page)).toBe('/sales/quotes/new'); a.yes = true; await box(page).click(); await page.keyboard.type('x'); await step(page, -1); N('after leaving', { asked: a.asked, at: at(page) }); expect(at(page)).toBe('/sales/quotes');
});
test('880-8 two half-filled forms on one page ask once', async ({ page }) => {
  const a = answers(page); await page.goto('/admin/parties'); await settled(page); await main(page).locator('tbody a').filter({ hasNotText: 'Counter customer' }).first().click(); await expect.poll(() => at(page)).not.toBe('/admin/parties'); await settled(page);
  const city = main(page).getByLabel('City', { exact: true }), days = main(page).getByLabel('Credit days', { exact: true }); await city.click(); await page.keyboard.type('Half'); await days.click(); await page.keyboard.type('9'); const held = await days.inputValue(); const url = at(page); await step(page, -1);
  if (!(await able(page))) { expect(a.asked).toEqual([]); expect(at(page)).toBe('/admin/parties'); return; }
  expect(a.asked).toEqual([ASK]); expect(at(page)).toBe(url); await expect(days).toHaveValue(held);
  // Told to stay, the page stays guarded, by Back and by a link.
  a.asked.length = 0; await days.click(); await step(page, -1); expect(a.asked).toEqual([ASK]); expect(at(page)).toBe(url); await expect(city).toHaveValue(/Half/);
  a.asked.length = 0; await page.getByRole('navigation', { name: 'You are here' }).getByRole('link', { name: 'Parties', exact: true }).click(); await page.waitForTimeout(500); expect(a.asked).toEqual([ASK]); expect(at(page)).toBe(url);
  a.asked.length = 0; a.yes = true; await days.click(); await step(page, -1); N('leaving two forms', { asked: a.asked, at: at(page) }); expect(at(page)).toBe('/admin/parties'); expect.soft(a.asked).toEqual([ASK]);
});
/** A draft stock count filled in and ready to save; how many the database holds is counted by its own reason. */
const fillCount = async (p: Page, reason: string) => {
  const store = String((await sql('select name from radcore.locations where id = $1', [ids.store]))[0]!['name']), it = item('plain'); await follow(p, '/stock/counts', '/stock/counts/new');
  const pick = async (label: RegExp, text: string) => { const c = main(p).getByRole('combobox', { name: label }).first(); await c.click(); await c.fill(text); await p.getByRole('option').filter({ hasText: text }).first().click(); };
  await pick(/^Place$/, store); await main(p).getByLabel('Reason').fill(reason); await pick(/^Item/, it.name); await main(p).getByLabel('Batch', { exact: true }).first().selectOption({ label: 'B1' }); await main(p).getByLabel('Found', { exact: true }).first().fill('1');
};
const saved = async (reason: string) => Number((await sql('select count(*)::int as n from radcore.stock_counts where reason like $1', [`${reason}%`]))[0]!['n']);
const save = (p: Page) => main(p).getByRole('button', { name: 'Save the count' }), RECORD = /^\/stock\/counts\/[0-9a-f-]{36}$/;
for (const status of [409, 500]) test(`880-9 a save refused with ${status}: still asked on leaving, then saved once`, async ({ page }) => {
  const a = answers(page), reason = `Refused ${status} ${Date.now()}`; await fillCount(page, reason); let tries = 0;
  await page.route('**/api/stock/counts', async (r) => { if (r.request().method() !== 'POST' || tries++ > 0) return r.fallback(); return r.fulfill({ status, json: { code: status === 409 ? 'conflict' : 'server_error', message: 'Made-up refusal', issues: [], requestId: 'e2e' } }); });
  await save(page).click(); await expect(page.getByRole('alert').filter({ hasText: /\S/ }).first()).toBeVisible(); expect(await saved(reason)).toBe(0); N(`refused ${status} said`, await page.getByRole('alert').filter({ hasText: /\S/ }).allInnerTexts());
  if (await able(page)) { await main(page).getByLabel('Reason').click(); await step(page, -1); expect(a.asked).toEqual([ASK]); expect(at(page)).toBe('/stock/counts/new'); }
  a.asked.length = 0; await page.getByRole('navigation', { name: 'You are here' }).getByRole('link').last().click(); await page.waitForTimeout(500); expect(a.asked).toEqual([ASK]); expect(at(page)).toBe('/stock/counts/new'); await expect(main(page).getByLabel('Reason')).toHaveValue(reason);
  a.asked.length = 0; await save(page).click(); await expect.poll(() => at(page), { timeout: 20_000 }).toMatch(RECORD); expect(await saved(reason)).toBe(1); expect(a.asked).toEqual([]);
});
for (const [how, edit, yes] of [['nothing changed since', false, true], ['changed since, told to stay', true, false], ['changed since, told to leave', true, true]] as const) test(`880-10 Back while a save is running, ${how}: one record`, async ({ page }) => {
  const a = answers(page), reason = `Running ${Date.now()}`; await fillCount(page, reason); let posts = 0, answer = () => {}; const held = new Promise<void>((r) => { answer = r; });
  await page.route('**/api/stock/counts', async (r) => { if (r.request().method() !== 'POST') return r.fallback(); posts += 1; const real = await r.fetch(); await held; await r.fulfill({ response: real }).catch(() => undefined); });
  await save(page).click(); await expect.poll(() => saved(reason)).toBe(1); if (edit) { await main(page).getByLabel('Reason').click(); await page.keyboard.press('End'); await page.keyboard.type(' more'); }
  a.yes = yes; await step(page, -1); const can = await able(page); N(`${how}: Back`, { asked: a.asked, at: at(page) }); if (!edit || !can) expect(a.asked).toEqual([]); else expect(a.asked).toEqual([ASK]);
  if (edit && !yes && can) { expect(at(page)).toBe('/stock/counts/new'); await save(page).click().catch(() => undefined); answer(); await expect.poll(() => at(page), { timeout: 20_000 }).toMatch(RECORD); }
  else { expect(at(page)).toBe('/stock/counts'); await step(page, 1); await expect.poll(() => at(page)).toBe('/stock/counts/new'); await settled(page); await expect(main(page).getByLabel('Reason')).toHaveValue(''); answer(); await page.waitForTimeout(2500); N(`${how}: after the late answer`, { at: at(page), said: await page.getByRole('status').allInnerTexts() }); }
  expect(posts).toBe(1); expect(await saved(reason)).toBe(1);
});
const quotes = async (note: string) => Number((await sql('select count(*)::int as n from radcore.sales_quotes where notes = $1', [note]))[0]!['n']);
for (const width of [1366, 320]) test(`880-11 a new quote saved with no customer is refused by the form, then saved once, at ${width} px`, async ({ page }) => {
  const a = answers(page), note = `No customer ${width} ${Date.now()}`; let posts = 0; page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/sales/quotes') posts += 1; });
  await page.setViewportSize({ width, height: 800 }); await page.goto('/sales/quotes/new'); await settled(page);
  const pick = async (box: ReturnType<Page['getByRole']>, name: string) => { await box.fill(name); await page.getByRole('option', { name }).first().click(); await expect(box).toHaveValue(new RegExp(name)); };
  const line = page.getByRole('group', { name: /^Line 1\b/ }), save = page.getByRole('button', { name: 'Save the quote', exact: true });
  await pick(line.getByRole('combobox', { name: 'Item' }), item('plain').name); await line.getByLabel('Quantity').fill('1'); await line.getByLabel('Rate').fill('100'); await main(page).getByLabel('Notes').first().fill(note);
  await save.click(); await page.waitForTimeout(1000); N(`quote ${width} refused`, await page.locator('[role="alert"], .kit-field-error').filter({ hasText: /\S/ }).allInnerTexts()); expect(at(page)).toBe('/sales/quotes/new'); expect(posts).toBe(0); await expect(save).toBeEnabled();
  await pick(page.getByRole('combobox', { name: 'Customer' }), BUYER); await save.click(); await expect.poll(() => at(page), { timeout: 20_000 }).toMatch(/^\/sales\/quotes\/[0-9a-f-]{36}$/); await settled(page);
  expect(posts).toBe(1); expect(await quotes(note)).toBe(1); expect(a.asked).toEqual([]);
});
