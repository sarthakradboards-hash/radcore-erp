// Test round only, never merged (RAD-278, #1306): quantities of 1,000 and over on screens, printouts, forms and files. Made-up data.
import { parsePdf } from '../packages/lib-platform/src/import/read-pdf.ts';
import { expect, test } from './fixtures.ts';
import { btn, call, enc, faults, main, open, seedSales, today } from './o6.ts';
import { stateFor } from './people.ts';
import type { Page } from '@playwright/test';
test.use({ actionTimeout: 15_000, storageState: stateFor('admin') });
test.describe.configure({ timeout: 240_000 });
const say = (what: string, v: unknown) => console.log(`OC5 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
let s: Awaited<ReturnType<typeof seedSales>>;
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); s = await seedSales(browser, baseURL!); });
/** Numbers still written the old way: four digits or more in a row, or a quantity's empty decimals. Years, codes and phone numbers are told apart by hand. */
const old = (text: string) => [...new Set([...text.matchAll(/(?<![\w,./₹-])(\d{4,}(\.\d+)?|[\d,]+\.000)(?![\w/,-])/g)].map((m) => text.slice(Math.max(0, m.index - 25), m.index + m[0].length + 8).replace(/\s+/g, ' ')))];
export async function look(page: Page, what: string, path: string, wants: string[], phone = true) {
  await open(page, path); const box = (await main(page).count()) > 0 ? main(page) : page.locator('body'); for (const w of wants) await expect.soft(box, `${what} shows ${w}`).toContainText(w); const text = await box.innerText();
  say(`${what}`, { found: wants.filter((w) => text.includes(w)), missing: wants.filter((w) => !text.includes(w)), old: old(text) }); if (!phone) return;
  const wide = page.viewportSize()!; await page.setViewportSize({ width: 320, height: 640 }); await page.waitForTimeout(250); say(`${what} at 320, faults`, await faults(page)); await page.setViewportSize(wide);
}


test.describe('the rest', () => {
  test.use({ expectedStatuses: [409, 422] });
  test('item history, switching an item off, and a purchase order printed', async ({ page, browser, baseURL }) => {
    const r = page.request; await open(page, `/admin/items/${s.itemId}`); const tab = page.getByRole('tab', { name: /history|movement/i }); say('tabs', await page.getByRole('tab').allInnerTexts()); await tab.first().click(); await expect.soft(main(page)).toContainText('1,50,000'); await expect.soft(main(page)).toContainText('1,500'); say('history', { old: old(await main(page).innerText()), rows: (await main(page).getByRole('row').allInnerTexts()).slice(0, 8).map((x) => x.replace(/\s+/g, ' ')) });
    await page.setViewportSize({ width: 320, height: 640 }); await page.waitForTimeout(250); say('history at 320, faults', await faults(page)); await page.setViewportSize({ width: 1280, height: 800 });
    await btn(page, 'More').click(); await page.getByRole('menuitem', { name: 'Switch off' }).or(page.getByRole('button', { name: 'Switch off', exact: true })).first().click(); const d = page.getByRole('dialog'); await d.getByRole('button', { name: /^Switch off/ }).click(); await expect.soft(d).toContainText(/still has \d,\d\d,\d{3} NOS/); say('switching off', (await d.innerText()).replace(/\s+/g, ' ')); await d.getByRole('button', { name: 'Cancel' }).click();
    const { id } = await call<{ id: string }>(r, 'post', '/purchasing/orders', { supplierId: s.supplierId, businessDate: today, expectedBy: null, notes: null, texts: [], lines: [{ itemId: s.itemId, qty: '125000', rate: '0.01' }] });
    const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }); const placed = await call<unknown>(owner.request, 'post', `/purchasing/orders/${id}/place`, { id }); say('placed', placed); await owner.close();
    for (const paper of ['a4', 'thermal80']) { const pdf = await r.get(`/api/purchasing/orders/${id}/pdf?input=${enc({ id, paper })}`); expect.soft(pdf.status(), paper).toBe(200); if (pdf.status() !== 200) { say(`print purchase order ${paper}`, (await pdf.text()).slice(0, 200)); continue; } const text = (await parsePdf(new Uint8Array(await pdf.body()))).flat().map((l) => l.map((p) => p.text).join(' ')).join('\n'); say(`print purchase order ${paper}`, { has: text.split('\n').filter((l) => l.includes('1,25,000')), old: old(text) }); expect.soft(text).toContain('1,25,000'); }
  });
});
