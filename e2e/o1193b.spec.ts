// Test round only (#1193's second commit): TDS typed on one tab is kept, the price list tab says loading or failed, and the gap under the facts on every record page. Made-up data.
import type { Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { call, main, seedSales, sql } from './o3.ts';
import { stateFor } from './people.ts';
import { bothThemes, faults, r6, rows } from './rows.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000, expectedStatuses: [500, 503] });
test.describe.configure({ timeout: 400_000 });
const say = (what: string, v: unknown) => console.log(`O1193b ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
// WebKit's own picture-taking adds an inline style the page's rules refuse, which the fixture would count as the page's error.
const shot = async (page: Page, name: string) => { if (test.info().project.name !== 'webkit') await page.screenshot({ path: `e2e/shots/o1193b-${name}-${test.info().project.name}.png`, fullPage: true }); };
const pages: [string, string][] = []; let s: Awaited<ReturnType<typeof seedSales>>;
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(400_000); s = await seedSales(browser, baseURL!); await rows(baseURL!);
  const first = async (name: string, path: string, text: string, v: unknown[]) => { const r = (await sql(text, v))[0]; if (r === undefined) say('no row for', name); else pages.push([name, `${path}/${String(r['id'])}`]); };
  pages.push(['invoice', `/sales/invoices/${s.open.id}`], ['invoice-draft', `/sales/invoices/${s.draft.id}`], ['customer', `/admin/parties/${s.dealerId}`], ['supplier', `/admin/parties/${s.supplierId}`], ['item', `/admin/items/${s.itemId}`]);
  await first('order', '/sales/orders', 'select id from radcore.sales_orders where party_id = $1 limit 1', [s.dealerId]); await first('quote', '/sales/quotes', 'select id from radcore.sales_quotes where party_id = $1 limit 1', [s.otherId]);
  await first('lead', '/crm/leads', 'select id from radcore.leads where name like $1 limit 1', [`Bela ${r6}%`]); await first('job', '/workshop/jobs', 'select id from radcore.jobs order by created_at desc limit 1', []);
  const c = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }), today = indiaDate(new Date());
  try {
    const po = await call<{ id: string }>(c.request, 'post', '/purchasing/orders', { supplierId: s.supplierId, businessDate: today, expectedBy: null, notes: 'E2E: a note long enough to take more than one line on a narrow phone', lines: [{ itemId: s.itemId, qty: '5', rate: '500' }] }); pages.push(['purchase-order', `/purchases/orders/${po.id}`]);
    say('placing', await call(c.request, 'post', `/purchasing/orders/${po.id}/place`, { id: po.id })); const line = (await sql('select id from radcore.purchase_order_lines where order_id = $1', [po.id]))[0]!['id'];
    const bill = await call<{ id: string }>(c.request, 'post', '/purchasing/bills', { supplierId: s.supplierId, businessDate: today, supplierInvoiceNumber: `E2E-${r6}`, supplierInvoiceDate: today, supplierGstin: null, statedTotal: '2500.00', fileId: null, notes: null, lines: [{ kind: 'goods', poLineId: line, receiptLineId: null, qty: '5', rate: '500' }] }); pages.push(['purchase-bill', `/purchases/bills/${bill.id}`]);
  } catch (e) { say('purchase seed stopped', String(e).slice(0, 500)); } finally { await c.close(); }
});
test('the gap under the facts: every record page at four widths', async ({ page }) => {
  for (const [name, path] of pages) {
    await page.setViewportSize({ width: 1366, height: 800 }); await page.goto(path); await expect(page.locator('.record-fields').first()).toBeVisible({ timeout: 30_000 }); await page.waitForTimeout(700);
    for (const width of [1366, 1280, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(200); const f = await faults(page);
      const box = await page.evaluate(() => { const b = document.querySelector<HTMLElement>('.record-fields')!, q = b.getBoundingClientRect(), kids = [...b.children].filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect()); return { wider: b.scrollWidth - b.clientWidth, out: kids.filter((k) => k.right > q.right + 1).length, gaps: kids.slice(1).map((k, i) => Math.round(k.top - kids[i]!.bottom)) }; });
      say(`${name} ${width}`, { f, ...box }); expect.soft(f, `${name} ${width}`).toEqual([]); expect.soft(box.out + Math.max(0, box.wider), `${name} ${width}`).toBe(0); if (width === 1366 || width === 320) await shot(page, `${name}-${width}`); }
    await bothThemes(page);
  }
});
test('TDS half typed is kept while looking at another tab, and leaving still asks', async ({ page }) => {
  await page.goto(`/admin/parties/${s.supplierId}`); const tab = (n: string) => main(page).locator('.record-tabs').first().getByRole('tab', { name: n, exact: true }); await tab('TDS').click(); const reason = main(page).locator('textarea[name="reason"]'); await expect(reason).toBeVisible(); await reason.fill('Half typed'); await main(page).locator('[name="panInoperative"]').check();
  await tab('History').click(); await expect(reason).toBeHidden(); await expect(main(page).getByRole('button', { name: 'Save the TDS terms' })).toBeHidden(); for (let i = 0; i < 25; i++) { await page.keyboard.press('Tab'); expect(await page.evaluate(() => (document.activeElement as HTMLElement).checkVisibility())).toBe(true); }
  await page.setViewportSize({ width: 320, height: 800 }); expect.soft(await faults(page)).toEqual([]); await shot(page, 'supplier-tds-hidden-320'); await page.setViewportSize({ width: 1366, height: 800 });
  await tab('TDS').click(); await expect(reason).toHaveValue('Half typed'); await expect(main(page).locator('[name="panInoperative"]')).toBeChecked();
  await tab('Price list').click(); const asked: string[] = []; page.once('dialog', (d) => { asked.push(d.message()); void d.dismiss(); }); await page.getByRole('navigation', { name: 'You are here' }).getByRole('link', { name: 'Parties' }).click(); await page.waitForTimeout(500); say('leaving from another tab', asked); expect(asked).toHaveLength(1); await expect(page).toHaveURL(new RegExp(s.supplierId));
  await tab('TDS').click(); await expect(reason).toHaveValue('Half typed'); await main(page).getByRole('button', { name: 'Save the TDS terms' }).click(); await expect(reason).toHaveValue(''); await expect(main(page).locator('[aria-label] dd').filter({ hasText: /inoperative/i }).first()).toBeVisible();
});
test('the price list tab says it is loading, says it failed, and tries again', async ({ page }) => {
  let go = () => {}, fail = true; const held = new Promise<void>((d) => { go = d; }); await page.route('**/api/sales/party-price-lists/**', async (r) => { if (r.request().method() !== 'GET') return r.continue(); await held; return fail ? r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'unavailable', message: 'Down', requestId: 'e2e' }) }) : r.continue(); });
  await page.goto(`/admin/parties/${s.dealerId}`); await main(page).getByRole('tab', { name: 'Price list', exact: true }).click(); const panel = main(page).getByRole('tabpanel', { name: 'Price list' }); await expect(panel.getByText('Loading…')).toBeVisible(); await shot(page, 'price-list-loading'); go();
  await expect(panel.getByRole('alert')).toBeVisible({ timeout: 30_000 }); say('failed words', await panel.innerText()); for (const width of [1366, 320]) { await page.setViewportSize({ width, height: 800 }); expect.soft(await faults(page)).toEqual([]); await shot(page, `price-list-failed-${width}`); } await bothThemes(page); fail = false; await panel.getByRole('button').first().click(); await expect(panel.getByText(new RegExp(`Odoo list ${s.u}`))).toBeVisible({ timeout: 30_000 }); await expect(panel.getByRole('alert')).toHaveCount(0);
});
