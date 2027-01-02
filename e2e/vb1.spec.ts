// Test round only, never merged (RAD-278, last checks part B): phone cards, stock on hand, choice lists, record pages at 320. Made-up data.
import { expect, expectAccessible, seriousA11yIssues, showTheme, test } from './fixtures.ts';
import { btn, call, enc, faults, main, open, seedSales, sql, today } from './o3.ts';
import { seedEmployee, seedPerson, stateFor } from './people.ts';
test.use({ actionTimeout: 15_000, storageState: stateFor('admin') });
test.describe.configure({ timeout: 240_000 });
const say = (what: string, v: unknown) => console.log(`OB1 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
let s: Awaited<ReturnType<typeof seedSales>>;
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); s = await seedSales(browser, baseURL!); });
const wrong = (x: string[]) => x.filter((y) => !y.startsWith('broken word') && !y.startsWith('scrolls inside') && !y.startsWith('cut off'));

for (const path of ['/sales/invoices', '/admin/parties', '/stock/on-hand']) test(`select all on cards: ${path}`, async ({ page }) => {
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 }); await open(page, path);
    const all = main(page).getByRole('checkbox', { name: 'Select all rows' }), each = main(page).locator('tbody tr[data-row] td.kit-pick input'), foot = main(page).locator('.kit-table-foot [role=status]');
    const n = await each.count(); expect(n).toBeGreaterThan(0); await expect(main(page).getByText('Select all', { exact: true })).toBeVisible();
    say(`${path} ${width} the tick boxes`, { rows: n, all: await main(page).locator('.kit-pick-all').boundingBox(), first: await each.first().boundingBox(), card: await main(page).locator('tbody tr[data-row]').first().boundingBox() });
    await main(page).getByText('Select all', { exact: true }).click(); await expect(all).toBeChecked(); for (const b of await each.all()) await expect(b).toBeChecked(); await expect(foot).toContainText(`${n} selected`); say(`${path} ${width} all ticked`, [await foot.innerText(), await main(page).locator('tfoot').allInnerTexts()]);
    await each.first().click(); await expect(each.first()).not.toBeChecked(); if (n > 1) { await expect(foot).toContainText(`${n - 1} selected`); expect(await all.evaluate((e: HTMLInputElement) => e.indeterminate)).toBe(true); await all.click(); await expect(each.first()).toBeChecked(); } else await all.click();
    await all.focus(); await page.keyboard.press('Space'); await expect(all).not.toBeChecked(); await expect(foot).not.toContainText('selected'); for (const b of await each.all()) await expect(b).not.toBeChecked(); await expect(all).toBeFocused();
    const f = await faults(page); say(`${path} ${width} looks`, f); expect.soft(wrong(f)).toEqual([]);
  }
});

test('stock on hand at 360', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 }); await open(page, '/stock/on-hand'); const look = async (what: string) => { const f = await faults(page); say(`on hand, ${what}`, f); expect.soft(wrong(f), what).toEqual([]); }; await look('as it opens');
  const box = main(page).getByRole('searchbox').or(main(page).getByLabel(/search/i)).first(); await box.fill(s.u); await box.press('Enter'); const mine = main(page).locator('tbody tr[data-row]').filter({ hasText: s.u }); await expect(mine).toHaveCount(1); await expect(main(page).locator('tbody tr[data-row]')).toHaveCount(1); say('my card', (await mine.innerText()).replace(/\s+/g, ' ')); await look('one long name');
  const filters = main(page).getByRole('button', { name: /^(More|Filters?|Show filters)/i }).first(); if (await filters.isVisible().catch(() => false)) { say('a button for the rest', await filters.innerText()); await filters.click(); }
  const place = main(page).getByLabel('Place', { exact: true }); say('the place box shows', await place.isVisible()); if (await place.isVisible()) { const opts = await place.locator('option').allInnerTexts(); await place.selectOption({ label: opts.find((x) => x.includes(s.u))! }); await expect(mine).toHaveCount(1); await look('a long place chosen'); const other = opts.find((x) => !x.includes(s.u) && opts.indexOf(x) > 0); if (other !== undefined) { await place.selectOption({ label: other }); await expect(mine).toHaveCount(0); await look('another place'); } await place.selectOption(''); }
  const below = main(page).getByRole('checkbox', { name: /minimum/i }); await below.check(); await page.waitForLoadState('networkidle'); await expect(below).toBeFocused(); await look('below the minimum'); await below.uncheck(); await expect(mine).toHaveCount(1); await expectAccessible(page); await showTheme(page, 'dark'); await expectAccessible(page);
});

test('a choice list: search, arrows, Escape, long names', async ({ page }) => {
  const api = page.request, tag = `Zq${s.u}`; for (let i = 1; i <= 12; i++) await call(api, 'post', '/parties', { name: `${tag} Kancheepuram Varadharaja Perumal Handloom and Electric Mobility Cooperative Society ${String(i).padStart(2, '0')}`, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '33', phone: null, email: null, addressLine1: null, addressLine2: null, city: 'Kancheepuram', pincode: null });
  for (const [width, height] of [[1366, 768], [360, 640]] as const) {
    await page.setViewportSize({ width, height }); await open(page, '/sales/quotes/new'); const box = main(page).getByRole('combobox', { name: /customer/i }).first(); await box.click(); await box.pressSequentially(tag, { delay: 20 }); const opt = page.getByRole('option').filter({ hasText: tag }); await expect.poll(() => opt.count()).toBeGreaterThan(4); const n = await page.getByRole('option').count(), active = () => page.locator('[role=option][data-selected="true"]').innerText();
    const pop = await page.locator('.kit-picker-pop:visible').evaluate((e) => { const b = e.getBoundingClientRect(), cut = Array.from(e.querySelectorAll('[role=option]')).filter((o) => o.scrollWidth > o.clientWidth + 1).length; return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, wide: innerWidth, high: innerHeight, cut, scrolls: [e.scrollHeight, e.clientHeight], first: e.querySelector('[role=option]')!.getBoundingClientRect().height }; }); say(`the list at ${width}`, { n, ...pop }); expect.soft(pop.right).toBeLessThanOrEqual(pop.wide + 1); expect.soft(pop.left).toBeGreaterThanOrEqual(-1); expect.soft(pop.bottom).toBeLessThanOrEqual(pop.high + 1); expect.soft(pop.cut).toBe(0);
    const one = await active(); await page.keyboard.press('ArrowDown'); const two = await active(); expect(two).not.toBe(one); await page.keyboard.press('ArrowUp'); expect(await active()).toBe(one); for (let i = 0; i < n - 1; i++) await page.keyboard.press('ArrowDown'); const last = page.locator('[role=option][data-selected="true"]'); await expect(last).toBeInViewport({ ratio: 0.9 }); say(`the last at ${width}`, await last.innerText()); await expect(box).toBeFocused(); expect(await box.inputValue()).toBe(tag);
    await page.keyboard.press('Escape'); await expect(page.locator('.kit-picker-pop:visible')).toHaveCount(0); await expect(box).toBeFocused(); say(`after Escape at ${width}`, await box.inputValue()); await page.keyboard.press('Enter'); await expect(page).toHaveURL(/quotes\/new/); await page.keyboard.press('ArrowDown'); await expect(opt.first()).toBeVisible(); const want = await active(); await page.keyboard.press('Enter'); await expect(page.locator('.kit-picker-pop:visible')).toHaveCount(0); say(`chosen at ${width}`, [want, await box.inputValue()]); expect(want).toContain((await box.inputValue()).slice(0, 60));
    await box.click(); await box.pressSequentially('qqqqzz nobody'); await expect(page.locator('.kit-picker-pop:visible')).toContainText(/no|match/i); say(`no match at ${width}`, await page.locator('.kit-picker-pop:visible').innerText()); await page.keyboard.press('Escape'); await page.keyboard.press('Tab'); say(`left without choosing at ${width}`, await box.inputValue()); const f = await faults(page); say(`the form at ${width}`, f); expect.soft(wrong(f)).toEqual([]);
  }
  // In a dialog the first Escape closes the list only.
  await page.setViewportSize({ width: 1366, height: 768 }); await open(page, '/admin/items'); say('items page buttons', await main(page).getByRole('button').allInnerTexts());
});

const LONG = 'Lakshminarayanan Venkatasubramanian Krishnamurthy';
test('record pages at 320 with long names', async ({ page, baseURL }) => {
  const api = page.request, newest = async (path: string) => (await call<{ items: { id: string }[] }>(api, 'get', `${path}?input=${enc({ filter: {}, limit: 1 })}`)).items[0]?.id;
  const lead = await call<{ id?: string }>(api, 'post', '/leads', { phone: `9${String(Date.now()).slice(-9)}`, name: `${LONG} ${s.u}`, source: 'manual', modelWanted: 'RadBoard Urban Commuter 2000W with the long range battery' });
  const emp = await seedEmployee(await seedPerson('sales', { name: `${LONG} ${s.u}` })); const unit = (await sql(`select id from radcore.serials limit 1`).catch(() => []))[0]?.['id']; void baseURL;
  const count = (await call<{ id: string }>(api, 'post', '/stock/counts', { locationId: s.locationId, countedAt: new Date(Date.now() - 60_000).toISOString(), businessDate: today, reason: `Year end count after the monsoon flooding ${s.u}`, lines: [{ itemId: s.itemId, batchId: s.batchId, qty: '11.000', serials: [] }] })).id;
  const pages: Record<string, string | undefined> = { invoice: `/sales/invoices/${s.open.id}`, 'cancelled invoice': `/sales/invoices/${s.cancelled.id}`, quote: await newest('/sales/quotes'), order: await newest('/sales/orders'), delivery: await newest('/sales/deliveries'), party: `/admin/parties/${s.dealerId}`, supplier: `/admin/parties/${s.supplierId}`, item: `/admin/items/${s.itemId}`, lead: `/crm/leads/${lead.id}`, 'lead to quote': `/crm/leads/${lead.id}/quote`, employee: `/hr/employees/${emp}`, count: `/stock/counts/${count}`, 'edit count': `/stock/counts/${count}/edit`, 'purchase order': await newest('/purchasing/orders'), receipt: await newest('/purchasing/receipts'), unit: unit === undefined ? undefined : `/stock/units/${String(unit)}` };
  for (const [k, root] of [['quote', '/sales/quotes'], ['order', '/sales/orders'], ['delivery', '/sales/deliveries'], ['purchase order', '/purchases/orders'], ['receipt', '/purchases/receipts']] as const) if (pages[k] !== undefined) pages[k] = `${root}/${pages[k]}`;
  await page.setViewportSize({ width: 320, height: 700 }); for (const [what, path] of Object.entries(pages)) { if (path === undefined) { say(`${what}: none to open`, null); continue; } await open(page, path); const f = await faults(page); say(`record ${what}`, { h1: (await page.getByRole('heading', { level: 1 }).first().innerText()).slice(0, 120), f }); expect.soft(wrong(f), what).toEqual([]); const a = await seriousA11yIssues(page); expect.soft(a, what).toEqual([]); }
  void btn;
});
