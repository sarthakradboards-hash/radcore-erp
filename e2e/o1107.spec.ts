// Test round only (#1107: D-008, D-036): quotes past their date, and orders that wait. Made-up data.
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, call, enc, earlier, showTheme, sql, today } from './o3.ts';
import { approve, batchId, behind, CHASSIS, ids, item, REJECTS, seed, STORE, u } from './o250.ts';
import { stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';
test.use({ storageState: stateFor('sales'), actionTimeout: 15_000, expectedStatuses: [409, 422] });
test.describe.configure({ timeout: 180_000 });
const say = (what: string, v: unknown) => console.log(`O1107 ${what} => ${JSON.stringify(v)}`);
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
async function narrow(p: Page, what: string) { const wide = p.viewportSize()!; await p.setViewportSize({ width: 320, height: 700 }); await p.waitForTimeout(250); expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} sideways`).toBeLessThanOrEqual(0); await expectAccessible(p); await p.screenshot({ path: `e2e/shots/o1107-${what}-320.png` }); await showTheme(p, 'dark'); await expectAccessible(p); await showTheme(p, 'light'); await p.setViewportSize(wide); }
/** The owner decides the override asked for on this order. */
async function decide(p: Page, browser: import('@playwright/test').Browser, baseURL: string, orderId: string, decision: 'approve' | 'reject') {
  await behind(browser, baseURL, async (_r, o) => { const all = await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/sales-order-override?input=${enc({ filter: {}, limit: 100 })}`), id = all.items.find((x) => x.recordId === orderId)!.id;
    const { versionHash } = await call<{ versionHash: string }>(o, 'get', `/approvals/sales-order-override/${id}?input=${enc({ id })}`); await call(o, 'post', `/approvals/sales-order-override/${id}/decision`, { id, decision, versionHash, ...(decision === 'reject' ? { reason: 'E2E: not now' } : {}) }); }); void p;
}
const orderOf = async (quoteId: string) => String((await sql('select id from radcore.sales_orders where quote_id = $1', [quoteId]))[0]!['id']);

const beside = async (p: Page, what: string, name: string, words: string) => { const r = row(p, name); await expect(r.locator('.kit-badge', { hasText: words })).toHaveText(words); await expect(p.locator('.kit-badge .kit-badge')).toHaveCount(0); const b = await r.locator('.kit-badge').evaluateAll((e) => e.map((x) => { const q = x.getBoundingClientRect(); return [x.textContent, Math.round(q.left), Math.round(q.top), Math.round(q.right), Math.round(q.bottom)]; })); say(`badges ${what}`, b); };
const waits = 'An override has been asked for.';
test('1107 badges on cards and lists, Confirm while it waits, and the customer’s history', async ({ page, browser, baseURL }) => {
  const late = `Late ${u}`, name = `Waits ${u}`; await quote(page, late, day(-1)); const id = await quote(page, name, null); await call(page.request, 'post', `/sales/quotes/${id}/accept`, { id, businessDate: today }); const order = await orderOf(id), party = String((await sql('select party_id from radcore.sales_orders where id = $1', [order]))[0]!['party_id']);
  await page.goto(`/sales/orders/${order}`); const press = async () => { await btn(page, 'Confirm').click(); await dialog(page).getByRole('button', { name: 'Confirm' }).click(); await expect(dialog(page).getByRole('alert').first()).toBeVisible(); };
  await press(); const ask = dialog(page).getByRole('button', { name: 'Ask for an override' }); await ask.click(); await expect(dialog(page)).toHaveCount(0); await expect(head(page).getByText('Draft · Waiting for approval')).toBeVisible();
  // At once, without leaving the page; then from the quote.
  await press(); await expect(dialog(page)).toContainText(waits); await expect(ask).toHaveCount(0); await dialog(page).getByRole('button', { name: 'Cancel' }).click(); await page.goto(`/sales/quotes/${id}`); await press(); await expect(dialog(page)).toContainText(waits); await expect(ask).toHaveCount(0); say('the quote’s dialog while it waits', await dialog(page).innerText()); await page.setViewportSize({ width: 320, height: 700 }); await expectAccessible(page); await page.screenshot({ path: 'e2e/shots/o1107-dialog-320.png' }); await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  for (const width of [1366, 768, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await page.goto('/sales/quotes'); await beside(page, `quotes ${width}`, late, 'Past its date'); await expect(row(page, name)).toContainText('Accepted, order waiting'); if (width === 320) await narrow(page, 'quotes'); await page.goto('/sales/orders'); await beside(page, `orders ${width}`, name, 'Waiting for approval'); if (width === 320) await narrow(page, 'orders'); }
  // The history, real rows.
  const parties = await sql('select party_id from radcore.sales_quotes q join radcore.parties p on p.id = q.party_id where p.name = $1', [late]); for (const width of [1366, 320]) { await page.setViewportSize({ width, height: 800 }); await page.goto(`/admin/parties/${String(parties[0]!['party_id'])}`); await expect(head(page).getByText('Past its date')).toBeVisible(); await page.goto(`/admin/parties/${party}`); await expect(head(page).getByText('Accepted, order waiting')).toBeVisible(); await head(page).getByRole('tab', { name: 'Orders' }).click(); await expect(head(page).getByText('Waiting for approval')).toBeVisible(); await expect(page.locator('.kit-badge .kit-badge')).toHaveCount(0); }
  await narrow(page, 'history'); await page.setViewportSize({ width: 1366, height: 800 });
  // Turned down: it may be asked for again.
  await decide(page, browser, baseURL!, order, 'reject'); await page.goto(`/sales/orders/${order}`); await press(); await expect(ask).toBeVisible(); await expect(dialog(page)).not.toContainText(waits);
});
test.describe('the store', () => { test.use({ storageState: stateFor('admin') }); test('1107 Re-inspect asks for the condition, and takes "new"', async ({ page, browser, baseURL }) => {
  const serial = `S${CHASSIS[0]}`; await behind(browser, baseURL!, async (r, o) => { const b = await batchId(item('scooter').id, 'B1'); const s = await call<{ invoice: { id: string } }>(r, 'post', '/sales/quick-bills', { partyId: ids.buyer, businessDate: today, locationId: ids.store, notes: null, lines: [{ itemId: item('scooter').id, qty: '1', rate: '100.00', discountPercent: '0', batches: [{ batchId: b, qty: '1' }], serials: [serial] }], payments: [] }); const inv = await call<{ lines: { id: string }[] }>(r, 'get', `/sales/invoices/${s.invoice.id}?input=${enc({ id: s.invoice.id })}`); const { id } = await call<{ id: string }>(r, 'post', '/sales/credit-notes', { invoiceId: s.invoice.id, kind: 'goods', businessDate: today, locationId: ids.rejects, reason: 'E2E: came back', refund: null, lines: [{ invoiceLineId: inv.lines[0]!.id, qty: '1', batches: [{ batchId: b, qty: '1' }], serials: [serial] }] }); await call(r, 'post', `/sales/credit-notes/${id}/approval`, { id }); await approve(o, 'credit-note', id); });
  await page.goto(`/stock/transfers/new?reinspect=${ids.rejects}&item=${item('scooter').id}`); const condition = page.getByLabel('Condition found'); await expect(condition).toHaveValue(''); const from = page.getByLabel('From', { exact: true }); say('From', await from.locator('option').allInnerTexts()); if ((await from.inputValue()) === '') await from.selectOption({ label: REJECTS }); const save = btn(page, 'Move back to stock');
  await page.getByRole('combobox', { name: 'To', exact: true }).fill(STORE); await page.getByRole('option', { name: STORE }).first().click(); await page.getByLabel(/^Reason/).fill('E2E: looked at'); const unit = page.getByRole('checkbox', { name: new RegExp(serial) }); await unit.check(); await save.click(); await expect(condition).toHaveAttribute('aria-invalid', 'true'); await expect(condition).toHaveAccessibleDescription(/Choose the condition found/); say('cursor on the condition', await condition.evaluate((e) => e === document.activeElement)); await narrow(page, 'reinspect'); await condition.selectOption('new'); const [res] = await Promise.all([page.waitForResponse((x) => x.request().method() === 'POST' && /stock/.test(x.url())), save.click()]); say('sent', [res.status(), res.request().postDataJSON(), (await res.text()).slice(0, 200)]); expect(res.status()).toBe(200);
  await page.goto('/stock/transfers/new'); await expect(page.getByLabel(/^Reason/)).toBeVisible(); await expect(page.getByLabel('Condition found')).toHaveCount(0);
}); });
