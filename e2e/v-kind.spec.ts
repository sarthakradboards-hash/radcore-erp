// Test round only, never merged (RAD-278, #1179, D-039): a new credit note has no kind until it is chosen. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000, expectedStatuses: [422] });
test.describe.configure({ mode: 'default', timeout: 240_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), old = indiaDate(new Date(Date.now() - 60 * 86_400_000)), DEALER = `Kind dealer ${u}`;
const id = { item: '', dear: '', shop: '', party: '' }, run = { first: '', second: '', third: '', late: '', lateLine: '', waiting: '' }; let batch = '';
const N = (what: string, v: unknown) => console.log(`VK ${test.info().project.name} ${what} => ${JSON.stringify(v)}`), q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
async function post<T = { id: string }>(r: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> { const res = await r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } }); expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
async function get<T>(r: APIRequestContext, path: string, input: object): Promise<T> { const res = await r.get(`/api${path}?input=${q(input)}`); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
let bank = ''; const inv = { part: '', paid: '', thirds: '' };
const bill = async (r: APIRequestContext, delivery: string, on: string) => { const d = await get<{ lines: { id: string; qty: string }[] }>(r, `/sales/deliveries/${delivery}`, { id: delivery }), { id: inv } = await post(r, 'post', '/sales/invoices', { partyId: id.party, businessDate: on, notes: null, shipTo: null, lines: d.lines.map((l) => ({ deliveryLineId: l.id, qty: l.qty })) }); await post(r, 'post', `/sales/invoices/${inv}/post`, { id: inv }); return inv; };
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000); await openYearFor(today); await openYearFor(old); const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }), owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }), r = admin.request, o = owner.request;
  try {
    await post(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }); const { id: categoryId } = await post(r, 'post', '/item-categories', { name: `Kind goods ${u}` });
    for (const [k, name, cost] of [['item', `Kind part ${u}`, '500'], ['dear', `Kind dear ${u}`, '1200']] as const) id[k] = (await post(r, 'post', '/items', { sku: `VK${k.toUpperCase()}-${u}`, name, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: cost })).id;
    id.shop = (await post(r, 'post', '/stock/locations', { code: `VK-${u}`, name: `Kind shop ${u}`, kind: 'store' })).id; batch = (await receiveStock([{ itemId: id.item, qty: '20', rate: '500' }], id.shop, old))[id.item]!;
    id.party = (await post(r, 'post', '/parties', { name: DEALER, kinds: ['customer', 'dealer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id; await post(r, 'put', `/parties/${id.party}/credit`, { id: id.party, creditDays: 30, creditLimit: '1000000.00', reason: 'E2E: terms' });
    const list = await post<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `Kind list ${u}`, taxInclusive: false }); await post(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [id.item, id.dear].map((itemId) => ({ itemId, rate: itemId === id.item ? '1000.00' : '1200.00' })) }); await post(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    const ask = (await get<{ items: { id: string; recordId: string }[] }>(o, '/approvals/price-list', { filter: {}, limit: 100 })).items.find((p) => p.recordId === list.draftId)!.id, { versionHash } = await get<{ versionHash: string }>(o, `/approvals/price-list/${ask}`, { id: ask });
    await post(o, 'post', `/approvals/price-list/${ask}/decision`, { id: ask, decision: 'approve', versionHash }); await post(o, 'put', `/sales/party-price-lists/${id.party}`, { partyId: id.party, priceListId: list.id, reason: 'E2E: price list' });
    const draft = async (qty: string, on: string, rate = '1000.00') => { const { id: order } = await post(r, 'post', '/sales/orders', { partyId: id.party, businessDate: on, notes: null, lines: [{ itemId: id.item, qty, rate, discountPercent: '0' }] }); await post(r, 'post', `/sales/orders/${order}/confirm`, { id: order }); const l = (await get<{ lines: { id: string }[] }>(r, `/sales/orders/${order}`, { id: order })).lines[0]!.id; return (await post(r, 'post', '/sales/deliveries', { orderId: order, locationId: id.shop, businessDate: on, notes: null, lines: [{ orderLineId: l, qty, batches: [{ batchId: batch, qty }], serials: [] }] })).id; };
    bank = (await get<{ items: { id: string; cash: boolean }[] }>(r, '/money-accounts', {})).items.find((a) => !a.cash)!.id;
    for (const [k, qty, rate] of [['part', '2', '1000.00'], ['paid', '1', '1000.00'], ['thirds', '3', '1000.30']] as const) { const d = await draft(qty, today, rate); await post(r, 'post', `/sales/deliveries/${d}/post`, { id: d }); inv[k] = await bill(r, d, today); }
  } finally { await admin.close(); await owner.close(); }
});
const main = (page: Page) => page.locator('#main'), flat = (s: string) => s.replace(/\s+/g, ' ').trim();
type Inv = { number: string; total: string; credited: string; creditNotes: { id: string; number: string }[]; paymentStatus: string; lines: { id: string; qty: string }[] };
const read = (r: APIRequestContext, i: string) => get<Inv>(r, `/sales/invoices/${i}`, { id: i });
/** A value credit, approved by the owner, so posted. Answers its id. */
async function credit(r: APIRequestContext, o: APIRequestContext, i: string, taxable: string, approve = true) {
  const { id: note } = await post(r, 'post', '/sales/credit-notes', { invoiceId: i, kind: 'value', businessDate: today, locationId: null, reason: 'E2E: late', refund: null, lines: [{ invoiceLineId: (await read(r, i)).lines[0]!.id, taxable }] }); if (!approve) return note;
  const { id: ask, versionHash } = await post<{ id: string; versionHash: string }>(r, 'post', `/sales/credit-notes/${note}/approval`, { id: note }); await post(o, 'post', `/approvals/credit-note/${ask}/decision`, { id: ask, decision: 'approve', versionHash }); return note;
}
const owner = async <T>(browser: import('@playwright/test').Browser, baseURL: string, work: (o: APIRequestContext) => Promise<T>) => { const c = await browser.newContext({ storageState: stateFor('owner'), baseURL }); try { return await work(c.request); } finally { await c.close(); } };
const badges = (page: Page) => main(page).locator('.kit-badge').filter({ hasText: /^(Part )?[Cc]redited$/ }), links = (page: Page) => page.getByRole('navigation', { name: 'Related records' }).getByRole('link', { name: /^Credit note / });
const fits = async (page: Page, what: string) => { for (const width of [1366, 768, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} at ${width}`).toBeLessThanOrEqual(0); await expect(page.locator('.kit-badge .kit-badge'), `no badge inside a badge at ${width}`).toHaveCount(0); if (width === 1366 || width === 320) await expectAccessible(page); } await page.setViewportSize({ width: 1366, height: 800 }); };
const row = async (page: Page, i: string) => { await page.goto('/sales/invoices'); const x = main(page).getByRole('row').filter({ has: page.locator(`a[href$="/sales/invoices/${i}"]`) }); await expect(x).toHaveCount(1); return x; };


type Note = { kind: string; status: string; lines: { taxable: string | null; qty: string | null }[]; refund: { amount: string } | null };
const note = (r: APIRequestContext, i: string) => get<Note>(r, `/sales/credit-notes/${i}`, { id: i });
const value = (page: Page) => page.getByRole('radio', { name: 'Value only' }), goods = (page: Page) => page.getByRole('radio', { name: 'Goods back' }), save = (page: Page) => page.getByRole('button', { name: 'Save the credit note' });
const SAY = 'Choose value only or goods back', said = (page: Page) => main(page).getByText(SAY, { exact: true }), group = (page: Page) => page.getByRole('group', { name: 'What is credited' });
const none = async (page: Page) => { await expect(save(page)).toBeVisible(); await expect(value(page)).not.toBeChecked(); await expect(goods(page)).not.toBeChecked(); };
/** Presses something in the invoice's bar, in "More" when it is there. */
const press = async (page: Page, name: string) => { const b = main(page).getByRole('link', { name, exact: true }).or(main(page).getByRole('button', { name, exact: true })); await expect(main(page).getByRole('heading', { level: 1 })).toContainText('INV'); if (!(await b.first().isVisible())) await main(page).getByRole('button', { name: /^More/ }).first().click(); await page.getByRole('menuitem', { name, exact: true }).or(b).filter({ visible: true }).first().click(); };
const saved = async (page: Page) => { await expect(page).toHaveURL(/\/sales\/credit-notes\/[0-9a-f-]{36}$/); return page.url().split('/').pop()!; };
let sent = 0; const posts = (page: Page) => { sent = 0; page.on('request', (q0) => { if (q0.method() === 'POST' && new URL(q0.url()).pathname === '/api/sales/credit-notes') sent++; }); };

test('k1 from the list: nothing chosen, an empty save and a save without a kind are refused and nothing is sent', async ({ page }) => {
  posts(page); await page.goto('/sales/credit-notes/new'); await none(page); await save(page).click(); await page.waitForTimeout(500); N('all empty says', await main(page).locator('.kit-field-error').allInnerTexts()); await none(page);
  await page.goto(`/sales/credit-notes/new?invoiceId=${inv.part}`); await none(page); await expect(group(page)).toHaveAttribute('data-required', 'true'); await expect(main(page)).not.toContainText('Type the taxable value'); await expect(main(page)).not.toContainText('Type the quantity coming back'); N('before choosing, the lines say', flat(await main(page).innerText())); await value(page).check(); await expect(main(page)).toContainText('Type the taxable value'); await goods(page).check(); await expect(main(page)).toContainText('Type the quantity coming back'); await page.goto(`/sales/credit-notes/new?invoiceId=${inv.part}`); await none(page); N('boxes before choosing', [await page.getByLabel('Taxable value').count(), await page.getByText('Back into these batches').count()]);
  await save(page).click(); await page.waitForTimeout(500); await expect(said(page), 'the first save names the kind too').toHaveCount(1); N('no reason and no kind says', await main(page).locator('.kit-field-error').allInnerTexts());
  await page.getByLabel('Reason').fill('E2E: no kind'); await save(page).click(); await expect(said(page)).toHaveCount(1); await expect(group(page)).toHaveAttribute('aria-invalid', 'true'); N('described and focused', await page.evaluate(() => [document.querySelector('fieldset[aria-invalid="true"]')?.getAttribute('aria-describedby'), (document.activeElement as HTMLInputElement).type, (document.activeElement as HTMLInputElement).value])); expect(sent).toBe(0); await fits(page, 'refused without a kind'); await page.goto(`/sales/credit-notes/new?invoiceId=${inv.part}`); await none(page); await value(page).focus(); await page.keyboard.press('Tab'); await page.getByLabel('Reason').fill('E2E: tabbed past'); await expect(main(page)).not.toContainText('Type the taxable value'); await expect(main(page).getByRole('textbox', { name: /taxable/i })).toHaveCount(0); await save(page).click(); await expect(said(page)).toHaveCount(1); expect(sent).toBe(0);
});
test('k2 from an invoice, Credit note: no kind comes along, each choice draws its own boxes, and value only saves as value', async ({ page, request }) => {
  await page.goto(`/sales/invoices/${inv.part}`); await press(page, 'Credit note'); await expect(page).toHaveURL(/credit-notes\/new\?invoiceId=/); await none(page); await page.getByLabel('Reason').fill('E2E: by value'); await save(page).click(); await expect(said(page)).toHaveCount(1);
  await value(page).check(); await expect(said(page)).toHaveCount(0); const box = main(page).getByRole('textbox', { name: /taxable/i }); await expect(box).toHaveCount(1); await goods(page).check(); await expect(box).toHaveCount(0); await expect(page.getByLabel('Goods come back to')).toBeVisible(); await fits(page, 'goods chosen'); await value(page).check(); await expect(page.getByLabel('Goods come back to')).toHaveCount(0);
  await box.fill('300'); await save(page).click(); const i = await saved(page), n = await note(request, i); expect([n.kind, n.status, n.lines[0]!.taxable]).toEqual(['value', 'draft', '300.00']);
  await page.reload(); await expect(main(page)).toContainText('Value only'); await expect(main(page)).not.toContainText(SAY); N('the draft', flat(await main(page).innerText()).slice(0, 400));
});
test('k3 from a paid invoice, Return goods: goods back comes along, and it saves as goods; Credit note beside it has no kind', async ({ page, request }) => {
  const { id: pay } = await post(request, 'post', '/payments', { kind: 'receipt', partyId: id.party, businessDate: today, amount: '1050.00', accountId: bank }); await post(request, 'post', `/payments/${pay}/allocations`, { id: pay, businessDate: today, lines: [{ documentTable: 'invoices', documentId: inv.paid, amount: '1050.00' }] });
  await page.goto(`/sales/invoices/${inv.paid}`); await press(page, 'Credit note'); await none(page);
  await page.goto(`/sales/invoices/${inv.paid}`); await press(page, 'Return goods'); await expect(goods(page)).toBeChecked(); await expect(value(page)).not.toBeChecked(); await expect(page.getByLabel(/^Into batch/)).toHaveValue('1');
  await page.getByLabel('Reason').fill('E2E: brought back'); await page.getByLabel('Goods come back to').selectOption({ label: `Kind shop ${u}` }); await page.getByLabel('Pay it from').selectOption(bank); await save(page).click();
  const n = await note(request, await saved(page)); expect([n.kind, n.status, Number(n.lines[0]!.qty), n.refund?.amount]).toEqual(['goods', 'draft', 1, '1050.00']); await page.reload(); await expect(main(page)).toContainText('Goods back'); await expect(main(page)).not.toContainText(SAY);
});
test('k4 drafts saved before, of either kind, open and say their kind, in the list too', async ({ page, request }) => {
  const i = await credit(request, request, inv.thirds, '100.00', false); await page.goto(`/sales/credit-notes/${i}`); await expect(main(page)).toContainText('Value only'); await page.goto('/sales/credit-notes'); await expect(main(page).getByRole('row').filter({ has: page.locator(`a[href$="/sales/credit-notes/${i}"]`) })).toContainText('Value only');
});
