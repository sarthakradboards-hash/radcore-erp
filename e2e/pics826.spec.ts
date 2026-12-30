// Test round only, never merged (RAD-277, #826): the pictures auditor-web asked for, and an emptied list's Save. Made-up data.
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { call, main, seedSales, sql, today } from './o3.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';
let s: Awaited<ReturnType<typeof seedSales>>, cookies: Parameters<ReturnType<Page['context']>['addCookies']>[0], orderId = '';
const eng = () => test.info().project.name;
const N = (what: string, v: unknown) => console.log(`PICS ${eng()} ${what} => ${JSON.stringify(v)}`);
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(240_000); s = await seedSales(browser, baseURL!);
  await seedRole('x_pics', 'E2E pictures', (await sql('select distinct permission from radcore.role_grants order by 1')).map((r) => String(r['permission'])));
  const api = await apiSignIn(baseURL!, (await seedPerson('x_pics')).email); cookies = (await api.storageState()).cookies as typeof cookies;
  orderId = (await call<{ id: string }>(api, 'post', '/purchasing/orders', { supplierId: s.supplierId, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId: s.itemId, qty: '2.000', rate: '500.00' }] })).id;
  const asked = await call<{ approvalId: string | null; versionHash: string | null }>(api, 'post', `/purchasing/orders/${orderId}/place`, {});
  if (asked.approvalId !== null) { const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }); await call(owner.request, 'post', `/approvals/purchase-order/${asked.approvalId}/decision`, { decision: 'approve', versionHash: asked.versionHash }); await owner.close(); }
  await api.dispose();
});
test.beforeEach(async ({ page }) => { await page.context().clearCookies(); await page.context().addCookies(cookies); });
// Playwright's own screenshot trips the app's style rule in WebKit: only that message is let through.
test.afterEach(async ({ pageProblems }) => { const all = pageProblems.splice(0); expect(eng() === 'webkit' ? all.filter((p) => !/style-src/.test(p)) : all).toEqual([]); });
const ready = async (p: Page) => { await expect(main(p).locator('h1').first()).toBeVisible({ timeout: 20_000 }); await expect(p.locator('.kit-skeleton').filter({ visible: true })).toHaveCount(0, { timeout: 20_000 }); await p.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined); };
const shot = (p: Page, name: string) => p.screenshot({ path: test.info().outputPath(`${eng()}-${name}.png`) });
const box = (l: Locator) => l.evaluate((e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom) }; });
const seen = (l: Locator) => l.evaluate((e) => { const r = e.getBoundingClientRect(); return [[r.left + 4, r.top + 3], [r.left + 4, r.bottom - 3]].every(([x, y]) => { const at = document.elementFromPoint(x!, y!); return at !== null && (at === e || e.contains(at)); }); });
const said = (p: Page) => main(p).locator('[role="alert"], .kit-field-error, .kit-form-alert').filter({ hasText: /\S/, visible: true }).allInnerTexts();
const sizes = [[1366, 768], [320, 640]] as const;
for (const [width, height] of sizes) {
  test(`pics filters ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    for (const [at, name, button] of [['/accounts/journal', 'journal', 'Show'], [`/accounts/collect/${s.dealerId}`, 'statement', 'Show']] as const) {
      await page.goto(at); await ready(page); const from = page.getByLabel('From', { exact: true }), b = page.getByRole('button', { name: button, exact: true }).first(); await from.scrollIntoViewIfNeeded(); await b.scrollIntoViewIfNeeded();
      N(`${name} ${width}`, { from: await box(from), to: await box(page.getByLabel('To', { exact: true })), show: await box(b) }); await shot(page, `${name}-${width}`);
    }
  });
  test(`pics emptied ${width}`, async ({ page }) => {
    test.setTimeout(120_000); await page.setViewportSize({ width, height }); const sent: string[] = []; page.on('request', (r) => { if (r.method() !== 'GET') sent.push(`${r.method()} ${new URL(r.url()).pathname}`); });
    const check = async (name: string) => { await page.waitForTimeout(700); const words = await said(page); N(`emptied ${name} ${width}`, { words, sent: sent.slice(), cursor: await page.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.textContent?.slice(0, 40)}`) }); await shot(page, `emptied-${name}-${width}`); const m = main(page).locator('[role="alert"], .kit-field-error, .kit-form-alert').filter({ hasText: /\S/, visible: true }).first(); if (await m.count() > 0) { N(`emptied ${name} ${width} message in view`, await seen(m)); await m.scrollIntoViewIfNeeded(); await shot(page, `emptied-${name}-${width}-message`); } expect.soft({ name, says: words.length > 0, screenFault: words.filter((w) => /cannot save|can’t save|report/i.test(w)), sent }).toEqual({ name, says: true, screenFault: [], sent: [] }); sent.length = 0; };
    page.on('dialog', (d) => void d.accept());
    await page.goto('/sales/invoices/new'); await ready(page); const c = page.getByRole('combobox', { name: /^Customer/ }); await c.click(); await c.fill(s.DEALER); await page.getByRole('option', { name: new RegExp(s.DEALER) }).first().click();
    const pick = page.getByLabel('A delivery to bill'); await expect(pick).toBeVisible(); await pick.selectOption({ index: 1 }); await main(page).getByRole('button', { name: 'Add its lines', exact: true }).click(); await main(page).getByRole('button', { name: 'Remove line 1', exact: true }).click(); await expect(main(page).getByRole('button', { name: 'Remove line 1', exact: true })).toHaveCount(0); sent.length = 0;
    await main(page).getByRole('button', { name: 'Save the invoice', exact: true }).click(); await check('invoice');
    await page.goto(`/purchases/receipts/new?orderId=${orderId}`); await ready(page); const gone = main(page).getByRole('button', { name: 'Remove line 1', exact: true }); await expect(gone).toBeVisible(); await gone.click(); await expect(gone).toHaveCount(0); sent.length = 0;
    await main(page).getByRole('button', { name: 'Save the arrival', exact: true }).click(); await check('receipt');
  });
}
test('pics party low box at 1366x400', async ({ page }) => {
  test.setTimeout(90_000); await page.setViewportSize({ width: 1366, height: 400 }); await page.goto('/admin/parties'); await ready(page); await page.getByRole('button', { name: 'New party' }).click(); const d = page.getByRole('dialog', { name: 'New party' });
  await d.getByLabel('Name', { exact: true }).fill(`Low ${s.u}`); await d.getByRole('group', { name: /^Kind/ }).getByRole('checkbox').first().check(); await d.getByLabel('State', { exact: true }).selectOption({ index: 5 }); await d.getByLabel('Shipping state').selectOption({ index: 5 }); for (const b of await d.locator('input[name^="ship"]').all()) await b.fill('Made up 1');
  const low = d.getByLabel('Shipping PIN code'); await low.fill('12'); await d.getByLabel('Name', { exact: true }).focus(); await d.getByRole('button', { name: 'Save party' }).click(); await expect(low).toHaveAttribute('aria-invalid', 'true'); await expect(low).toBeFocused(); await page.waitForTimeout(600);
  const word = d.locator('.kit-field-error').filter({ visible: true }).last(); const now = { box: await seen(low), message: await seen(word), text: await word.innerText() }; N('low box 1366x400', now); await shot(page, 'party-low-1366x400'); expect(now).toMatchObject({ box: true, message: true });
});
test('pics journal save at 320', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 }); await page.goto('/accounts/journal/new'); await ready(page); const b = page.locator('.kit-form-foot button[type="submit"], .kit-save-bar button').first(); const now = { seen: await seen(b), at: await box(b), text: await b.innerText() }; N('new journal save at 320', now); await shot(page, 'journal-new-320'); expect(now.seen).toBe(true);
});
