// Test round only, never merged (RAD-277, #954): what is typed at once after "Add a section" or "Add a note" lands in the new box. Made-up data.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { main } from './o3.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000 });
const N = (what: string, v: unknown) => console.log(`V954 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const u = randomUUID().slice(0, 5).toUpperCase(), ITEM = `Focus charger ${u}`, PARTY = `Focus Traders ${u}`;
const at = (p: Page) => p.evaluate(() => { const a = document.activeElement as HTMLElement | null; return `${a?.tagName} ${a?.getAttribute('name') ?? a?.getAttribute('aria-label') ?? a?.id ?? ''}`; });
const sideways = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** The rows as they stand: each text's words, and "item" for an item line. */
const order = (p: Page) => main(p).locator('[data-row]').evaluateAll((all) => all.map((r) => (r.matches('.record-text') ? (r.querySelector('input, textarea') as HTMLInputElement).value : 'item')));
const pick = async (p: Page, label: string, name: string, nth = 0) => { await main(p).getByRole('combobox', { name: label }).nth(nth).fill(name); await p.getByRole('option').filter({ hasText: name }).first().click(); };
test.beforeAll(async ({ browser, baseURL }) => {
  const c = await browser.newContext({ baseURL: baseURL!, storageState: stateFor('admin') }), post = async (path: string, data: unknown) => { const r = await c.request.post(`/api${path}`, { data, headers: { origin: baseURL!, 'idempotency-key': randomUUID() } }); if (!r.ok()) throw new Error(`${path} ${r.status()} ${await r.text()}`); return (await r.json()) as { id: string }; };
  const { id } = await post('/item-categories', { name: `Focus goods ${u}` });
  await post('/items', { sku: `FOC-${u}`, name: ITEM, categoryId: id, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '30' });
  await post('/parties', { name: PARTY, kinds: ['customer', 'supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '12 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' }); await c.close();
});
const FORMS = [['quote', '/sales/quotes', 'Customer', 'Save the quote'], ['sales order', '/sales/orders', 'Customer', 'Save the order'], ['purchase order', '/purchases/orders', 'Supplier', 'Save the draft']] as const;
for (const [name, base, party, save] of FORMS) for (const width of [1366, 320]) for (const how of ['the mouse', 'Enter', 'Space'] as const) {
  if (width === 320 && how === 'Space') continue;
  test(`954-1 ${name} at ${width} px with ${how}: typed at once, saved, and kept on the edit page`, async ({ page }) => {
    test.setTimeout(120_000); await page.setViewportSize({ width, height: 800 }); await page.goto(`${base}/new`); await pick(page, party, PARTY); await pick(page, 'Item', ITEM); await main(page).getByLabel(/^Rate/).first().fill('100');
    const add = async (button: string, words: string) => { const b = main(page).getByRole('button', { name: button, exact: true }); if (how === 'the mouse') await b.click(); else { await b.focus(); await page.keyboard.press(how); } await page.keyboard.type(words); };
    await add('Add a section', `First ${u}`); N(`${name} ${width} ${how} after a section`, await at(page)); expect(await order(page)).toEqual(['item', `First ${u}`]);
    await add('Add a note', `Note one ${u}`); N(`${name} ${width} ${how} after a note`, await at(page)); expect(await order(page)).toEqual(['item', `First ${u}`, `Note one ${u}`]);
    // Two of a kind, one after the other: the second takes the cursor, not the first.
    await add('Add a section', `Second ${u}`); await add('Add a section', `Third ${u}`); expect(await order(page)).toEqual(['item', `First ${u}`, `Note one ${u}`, `Second ${u}`, `Third ${u}`]);
    // An item line still takes the cursor in its own first box.
    await add('Add a line', ITEM); const boxes = main(page).getByRole('combobox', { name: 'Item' }); await expect(boxes).toHaveCount(2); await expect(boxes.nth(1)).toBeFocused(); await page.getByRole('option').filter({ hasText: ITEM }).first().click(); await main(page).getByLabel(/^Rate/).nth(1).fill('50');
    // Moved and removed rows keep their own words, and the keyboard's place.
    await main(page).getByRole('button', { name: 'Move section 3 up' }).click(); await expect.poll(() => order(page)).toEqual(['item', `First ${u}`, `Note one ${u}`, `Third ${u}`, `Second ${u}`, 'item']); await expect.poll(() => at(page)).toContain('Move section 2 up');
    await main(page).getByRole('button', { name: 'Remove section 3' }).click(); const want = ['item', `First ${u}`, `Note one ${u}`, `Third ${u}`, 'item']; await expect.poll(() => order(page)).toEqual(want); await expect.poll(() => page.evaluate(() => document.activeElement !== document.body)).toBe(true);
    expect(await sideways(page)).toBeLessThanOrEqual(0); await expectAccessible(page);
    await main(page).getByRole('button', { name: save, exact: true }).click(); await expect(page).toHaveURL(new RegExp(`${base}/[0-9a-f-]{36}$`)); for (const w of [`First ${u}`, `Note one ${u}`, `Third ${u}`]) await expect(main(page)).toContainText(w); await expect(main(page)).not.toContainText(`Second ${u}`);
    // The saved one opens with each row of its own kind, and a new section there takes the cursor too.
    await page.goto(`${page.url()}/edit`); await expect(main(page).getByRole('combobox', { name: 'Item' }).nth(1)).toHaveValue(ITEM); await expect.poll(() => order(page)).toEqual(want);
    await add('Add a section', `Added later ${u}`); expect(await order(page)).toEqual([...want, `Added later ${u}`]);
  });
}
