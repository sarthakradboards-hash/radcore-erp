// Test round only (#1078: D-074, D-088, D-076, D-008): quotes past their date, and orders that wait. Made-up data.
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, call, enc, earlier, showTheme, sql, today } from './o3.ts';
import { behind, item, seed, u } from './o250.ts';
import { stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';
test.use({ storageState: stateFor('sales'), actionTimeout: 15_000, expectedStatuses: [409, 422] });
test.describe.configure({ timeout: 180_000 });
const say = (what: string, v: unknown) => console.log(`O1078 ${what} => ${JSON.stringify(v)}`);
const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const WARN = 'This quote is past its valid-until date.';
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!); await openYearFor(earlier); await openYearFor(day(-5)); });
/** A customer with no credit and a sent quote to them, good until `until`. */
async function quote(p: Page, name: string, until: string | null, send = true) {
  const { id: partyId } = await call<{ id: string }>(p.request, 'post', '/parties', { name, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Made Road', addressLine2: null, city: 'Pune', pincode: '411001' });
  const { id } = await call<{ id: string }>(p.request, 'post', '/sales/quotes', { partyId, businessDate: day(-5), validUntil: until, notes: null, lines: [{ itemId: item('plain').id, qty: '1', rate: '100', discountPercent: '0' }], texts: [] });
  if (send) await call(p.request, 'post', `/sales/quotes/${id}/send`, { id }); return id;
}
const row = (p: Page, name: string) => p.getByRole('row').filter({ hasText: name });
const dialog = (p: Page) => p.getByRole('dialog');
const head = (p: Page) => p.locator('#main');
const nav = (p: Page, to: string) => p.getByRole('navigation').getByRole('link', { name: to, exact: true }).first();
async function narrow(p: Page, what: string) { const wide = p.viewportSize()!; await p.setViewportSize({ width: 320, height: 700 }); await p.waitForTimeout(250); expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} sideways`).toBeLessThanOrEqual(0); await expectAccessible(p); await p.screenshot({ path: `e2e/shots/o1078-${what}-320.png` }); await showTheme(p, 'dark'); await expectAccessible(p); await showTheme(p, 'light'); await p.setViewportSize(wide); }
/** The owner decides the override asked for on this order. */
async function decide(p: Page, browser: import('@playwright/test').Browser, baseURL: string, orderId: string, decision: 'approve' | 'reject') {
  await behind(browser, baseURL, async (_r, o) => { const all = await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/sales-order-override?input=${enc({ filter: {}, limit: 100 })}`), id = all.items.find((x) => x.recordId === orderId)!.id;
    const { versionHash } = await call<{ versionHash: string }>(o, 'get', `/approvals/sales-order-override/${id}?input=${enc({ id })}`); await call(o, 'post', `/approvals/sales-order-override/${id}/decision`, { id, decision, versionHash, ...(decision === 'reject' ? { reason: 'E2E: not now' } : {}) }); }); void p;
}
const orderOf = async (quoteId: string) => String((await sql('select id from radcore.sales_orders where quote_id = $1', [quoteId]))[0]!['id']);

for (const width of [1366, 390]) test(`1078 past its date, waiting, approved, confirmed at ${width}`, async ({ page, browser, baseURL }) => {
  await page.setViewportSize({ width, height: 800 }); const name = `Late ${width} ${u}`, id = await quote(page, name, day(-1)), good = `Today ${width} ${u}`, fine = await quote(page, good, today);
  await page.goto('/sales/quotes'); await expect(row(page, name)).toContainText('Past its date'); await expect(row(page, good)).toBeVisible(); await expect(row(page, good)).not.toContainText('Past its date'); if (width === 390) await narrow(page, 'quotes');
  await page.goto(`/sales/quotes/${fine}`); await btn(page, 'Confirm').click(); await expect(dialog(page)).toBeVisible(); await expect(page.getByText(WARN)).toHaveCount(0); await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await page.goto(`/sales/quotes/${id}`); await expect(head(page).getByText(WARN)).toBeVisible(); if (width === 390) await narrow(page, 'quote-late');
  await btn(page, 'Confirm').click(); await expect(dialog(page)).toContainText(WARN); await dialog(page).getByRole('button', { name: 'Confirm' }).click(); await expect(dialog(page).getByRole('alert').first()).toContainText('approve an override'); say('the date warning after the refusal', await dialog(page).getByText(WARN).count()); await dialog(page).getByRole('button', { name: 'Ask for an override' }).click();
  await expect(page).toHaveURL(/\/sales\/orders\/[0-9a-f-]{36}$/); await expect(head(page).getByText('Draft · Waiting for approval')).toBeVisible(); expect((await sql('select count(*)::int n from radcore.sales_orders where quote_id = $1', [id]))[0]!['n']).toBe(1); if (width === 390) await narrow(page, 'order-waiting');
  await page.goto('/sales/orders'); await expect(row(page, name)).toContainText('Waiting for approval'); if (width === 390) await narrow(page, 'orders');
  await page.goto(`/sales/quotes/${id}`); await expect(head(page).getByText('Accepted, order waiting')).toBeVisible(); await expect(page.getByText(WARN)).toHaveCount(0); if (width === 390) await narrow(page, 'quote-waiting');
  // Pressed again before anyone decided.
  await btn(page, 'Confirm').click(); await dialog(page).getByRole('button', { name: 'Confirm' }).click(); await expect(dialog(page).getByRole('alert').first()).toBeVisible(); say('confirm while it waits', await dialog(page).innerText()); const again = dialog(page).getByRole('button', { name: 'Ask for an override' });
  if (await again.isVisible()) { await again.click(); await page.waitForTimeout(1500); say('asked a second time', [await dialog(page).count() > 0 ? await dialog(page).innerText() : 'dialog gone', (await sql("select count(*)::int n from radcore.approvals where record_id::text = $1", [await orderOf(id)]).catch((e: Error) => [{ n: e.message }]))[0]!['n']]); } if (await dialog(page).count() > 0) await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await decide(page, browser, baseURL!, await orderOf(id), 'approve');
  // By the app's own links from here, so a list kept from before would show.
  await page.goto('/sales/quotes'); await expect(row(page, name)).toContainText('Accepted, order waiting'); await row(page, name).getByRole('link').first().click(); await expect(page).toHaveURL(new RegExp(id)); await btn(page, 'Confirm').click(); await dialog(page).getByRole('button', { name: 'Confirm' }).click(); await expect(dialog(page)).toHaveCount(0); await expect(head(page).getByText('Accepted, order waiting')).toHaveCount(0); await expect(head(page).getByText('Accepted', { exact: true }).first()).toBeVisible(); await expect(btn(page, 'Confirm')).toHaveCount(0);
  await nav(page, 'Quotes').click(); await expect(page).toHaveURL(/\/sales\/quotes$/); await page.waitForTimeout(1500); say('the quotes list straight after', await row(page, name).innerText()); await expect(row(page, name)).not.toContainText('order waiting');
  expect((await sql('select status from radcore.sales_orders where quote_id = $1', [id]))[0]!['status']).toBe('confirmed');
});

test('1078 turned down, and asked for from the order with the list read before', async ({ page, browser, baseURL }) => {
  const name = `Refused ${u}`, id = await quote(page, name, null); await call(page.request, 'post', `/sales/quotes/${id}/accept`, { id, businessDate: today }); const order = await orderOf(id);
  await page.goto('/sales/orders'); await expect(row(page, name)).toBeVisible(); await expect(row(page, name)).not.toContainText('Waiting for approval'); await row(page, name).getByRole('link').first().click(); await expect(page).toHaveURL(new RegExp(order));
  await btn(page, 'Confirm').click(); await dialog(page).getByRole('button', { name: 'Confirm' }).click(); await dialog(page).getByRole('button', { name: 'Ask for an override' }).click(); await expect(dialog(page)).toHaveCount(0); await expect(head(page).getByText('Draft · Waiting for approval')).toBeVisible();
  await nav(page, 'Orders').click(); await expect(page).toHaveURL(/\/sales\/orders$/); await page.waitForTimeout(1500); say('the orders list straight after asking', await row(page, name).innerText()); await expect(row(page, name)).toContainText('Waiting for approval');
  await decide(page, browser, baseURL!, order, 'reject'); await page.reload(); await expect(row(page, name)).not.toContainText('Waiting for approval'); await page.goto(`/sales/orders/${order}`); await expect(head(page).getByText('Draft', { exact: true }).first()).toBeVisible(); await expect(page.getByText('Waiting for approval')).toHaveCount(0); say('the order once turned down', (await head(page).innerText()).slice(0, 400)); await page.goto('/sales/quotes'); await expect(row(page, name)).toContainText('Accepted, order waiting');
});

test('1078 a date before the quote’s: a saved draft changed, and a lead’s quotation', async ({ page }) => {
  const said = 'Valid until cannot be before the quote’s date', id = await quote(page, `Draft ${u}`, day(3), false);
  await page.goto(`/sales/quotes/${id}/edit`); const box = page.getByLabel('Valid until'); await expect(box).toHaveValue(day(3)); await box.fill(day(-6)); await page.getByRole('button', { name: /^Save/ }).click(); await expect(page.getByText(said)).toBeVisible(); await expect(box).toHaveAttribute('aria-invalid', 'true'); say('cursor on the box', await box.evaluate((e) => e === document.activeElement)); await narrow(page, 'date-refused');
  await box.fill(day(-5)); await page.getByRole('button', { name: /^Save/ }).click(); await expect(page).toHaveURL(new RegExp(`/sales/quotes/${id}$`)); expect((await sql('select valid_until::text v from radcore.sales_quotes where id = $1', [id]))[0]!['v']).toBe(day(-5));
  const lead = await call<{ id: string }>(page.request, 'post', '/leads', { phone: `9${String(Date.now()).slice(-9)}`, name: `Lead ${u}`, source: 'manual' }); await page.goto(`/crm/leads/${lead.id}`); await page.getByRole('link', { name: 'New quotation' }).click(); const until = page.getByLabel('Valid until'); await until.fill(day(-1)); const line = page.getByRole('group', { name: /^Line 1\b/ }); await line.getByRole('combobox', { name: 'Item' }).fill(item('plain').name); await page.getByRole('option', { name: item('plain').name }).first().click(); await line.getByLabel('Rate').fill('100'); await page.getByRole('button', { name: /^Save/ }).click(); await expect(page.getByText(said)).toBeVisible(); await expect(until).toHaveAttribute('aria-invalid', 'true');
});
