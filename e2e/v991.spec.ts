// Test round only, never merged (RAD-277): #991, batch quantities filled oldest first on New delivery and New transfer. Made-up data.
import { randomBytes, randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import pg from 'pg';
import { indiaDate, quantityString, unitPriceString } from '@radcore/lib-common';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { postDocument, SOURCE_TABLE } from '../tools/stock-posting.ts';
import { expect, seriousA11yIssues, test } from './fixtures.ts';
import { call, main, seedSales, sql, theme, today } from './o3.ts';
import { apiSignIn, seedOwnScope, seedPerson, seedRole, stateFor } from './people.ts';
import { receiveStock } from './seed-stock.ts';

test.describe.configure({ mode: 'serial' }); test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
const N = (what: string, v: unknown) => console.log(`V991 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
// WebKit's own screenshots put a stylesheet line in the console: taken out again after each.
let said: string[] = []; test.beforeEach(({ pageProblems }) => { said = pageProblems; });
const shot = async (p: Page, name: string) => { const had = said.length; await p.screenshot({ path: test.info().outputPath(name), fullPage: true }); await p.waitForTimeout(150); const mine = said.splice(had).filter((x) => !/inline/.test(x) || !/style-src|stylesheet/.test(x)); said.push(...mine); };
const u = randomBytes(3).toString('hex').toUpperCase(), FULL = `Batch stockroom ${u}`, EMPTY = `Batch showroom ${u}`;
let s: Awaited<ReturnType<typeof seedSales>>, order: { id: string }, full: string, empty: string, item: string, units: { id: string; name: string };
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(240_000); s = await seedSales(browser, baseURL!); item = `Odoo part ${s.u}`;
  const adm = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }), r = adm.request;
  try {
    const place = async (code: string, name: string) => (await call<{ id: string }>(r, 'post', '/stock/locations', { code: `${code}${u}`, name, kind: 'store' })).id; full = await place('BF', FULL); empty = await place('BE', EMPTY); await place('BB', `Batch bare ${u}`);
    const pool = new pg.Pool({ connectionString: process.env['E2E_DATABASE_URL'] ?? 'postgres://radcore_app@127.0.0.1:5432/radcore_e2e', max: 1 });
    // Z1 came in first and has the later number, so an order by number would show.
    try { await runInTransaction(createDatabase(pool), { readOnly: false, isolation: 'read committed' }, { kind: 'system', name: 'e2e-v991', permissions: [] }, randomUUID(), async (ctx) => {
      for (const [day, batchNo, qty] of [[indiaDate(new Date(Date.now() - 86_400_000)), 'Z1', '3'], [today, 'A1', '10']] as const) await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: day, ins: [{ itemId: s.itemId, locationId: full, qty: quantityString().parse(qty), rate: unitPriceString().parse('500'), batches: [{ batchNo, qty: quantityString().parse(qty) }] }] });
    }); } finally { await pool.end(); }
    // The dealer has an overdue bill, which stops its orders: the other customer, on the dealer's own price list.
    const { priceListId } = await call<{ priceListId: string }>(r, 'get', `/sales/party-price-lists/${s.dealerId}?input=${encodeURIComponent(JSON.stringify({ partyId: s.dealerId }))}`); await call(r, 'put', `/parties/${s.otherId}/credit`, { id: s.otherId, creditDays: 30, creditLimit: '1000000.00', reason: 'E2E: terms' });
    const own = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }); await call(own.request, 'put', `/sales/party-price-lists/${s.otherId}`, { partyId: s.otherId, priceListId, reason: 'E2E: price list' }); await own.close();
    order = await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: s.otherId, businessDate: today, notes: null, lines: [{ itemId: s.itemId, qty: '5', rate: '1000.00', discountPercent: '0' }] }); await call(r, 'post', `/sales/orders/${order.id}/confirm`, { id: order.id });
    const { id: categoryId } = await call<{ id: string }>(r, 'post', '/item-categories', { name: `Batch units ${u}` }), name = `Batch scooter ${u}`;
    units = { name, id: (await call<{ id: string }>(r, 'post', '/items', { sku: `BU-${u}`, name, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: true, hasChassis: true, purchasePrice: '500' })).id };
    await receiveStock([{ itemId: units.id, qty: '2', rate: '500', units: [1, 2].map((n) => ({ serialNo: `BS${u}${n}`, chassisNo: `BC${u}${n}` })) }], full, today);
  } finally { await adm.close(); }
});
const pick = async (page: Page, label: RegExp, text: string, within: Locator | Page = page) => { const c = within.getByRole('combobox', { name: label }); await c.click(); await c.fill(text); await page.getByRole('option', { name: new RegExp(text) }).first().click(); };
const lineOf = (page: Page, n: number) => page.getByRole('group', { name: new RegExp(`^Line ${n}\\b`) });
const old = (l: Locator) => l.getByLabel(/^From batch Z1/), late = (l: Locator) => l.getByLabel(/^From batch A1/);
const holds = async (l: Locator, a: string, b: string, why: string) => { await expect(old(l), `${why}: oldest`).toHaveValue(a); await expect(late(l), `${why}: later`).toHaveValue(b); };

test('991-1 a delivery from an order: filled at once, typed and emptied boxes kept, saved, and filled again when edited', async ({ page }) => {
  test.setTimeout(150_000); await page.goto(`/sales/deliveries/new?orderId=${order.id}`); const l = lineOf(page, 1), qty = l.getByLabel('Quantity to deliver', { exact: true }), place = page.getByLabel('Deliver from');
  await place.selectOption({ label: EMPTY }); const none = l.getByText(`None at ${EMPTY}.`); await expect(none).toBeVisible(); N('none at', await none.innerText()); await expect(none).toContainText(FULL); await expect(none).toContainText(`Odoo store ${s.u}`); N('none at, then', await none.innerText()); await expect(l.getByRole('group', { name: 'Take from these batches' })).toHaveCount(0);
  await place.selectOption({ label: FULL }); await expect(qty).toHaveValue(/^5(\.0+)?$/); await holds(l, '3', '2', 'from the order'); await expect(none).toHaveCount(0);
  await qty.fill('2'); await holds(l, '2', '', 'less'); await qty.fill(''); await holds(l, '', '', 'no quantity'); await qty.pressSequentially('13', { delay: 20 }); await holds(l, '3', '10', 'typed key by key'); await expect(l.getByText(/short:/)).toHaveCount(0);
  await qty.fill('15'); await expect(l.getByText('2 short: there isn’t enough here for this quantity.')).toBeVisible(); await holds(l, '3', '10', 'too many'); await qty.fill('5'); await holds(l, '3', '2', 'back to five'); await expect(l.getByText(/short:/)).toHaveCount(0);
  // What the person empties or writes stays.
  await old(l).fill(''); await qty.fill('4'); await holds(l, '', '4', 'the oldest emptied'); await old(l).fill('1'); await qty.fill('3'); await holds(l, '1', '2', 'one written in the oldest');
  // Another place and back: filled afresh.
  await place.selectOption({ label: EMPTY }); await expect(none).toBeVisible(); await place.selectOption({ label: FULL }); await holds(l, '3', '', 'back at the place'); await qty.fill('4'); await holds(l, '3', '1', 'four');
  await page.getByRole('button', { name: 'Save the delivery' }).click(); await expect(page).toHaveURL(/\/sales\/deliveries\/[0-9a-f-]{36}$/); const at = page.url();
  const id = at.split('/').at(-1)!, kept = await sql('select b.batch_no, lb.qty from radcore.delivery_line_batches lb join radcore.delivery_lines l on l.id = lb.delivery_line_id left join radcore.batches b on b.id = lb.batch_id where l.delivery_id = $1 order by 1', [id]).catch((e: Error) => [{ e: e.message }]); N('saved', kept);
  await page.goto(`${at}/edit`); await holds(lineOf(page, 1), '3', '1', 'the draft reopened'); await lineOf(page, 1).getByLabel('Quantity to deliver', { exact: true }).fill('5'); await holds(lineOf(page, 1), '3', '2', 'the draft with a new quantity');
  await lineOf(page, 1).getByLabel('Quantity to deliver', { exact: true }).fill('4'); await holds(lineOf(page, 1), '3', '1', 'the draft again');
});

test('991-2 a transfer with two lines of one item: the second takes what the first leaves; saved as shown', async ({ page }) => {
  test.setTimeout(150_000); await page.goto('/stock/transfers/new'); const a = lineOf(page, 1), b = lineOf(page, 2), q = (l: Locator) => l.getByLabel('Quantity', { exact: true });
  // The quantity first, then the item and the place: filled all the same.
  await q(a).fill('5'); await pick(page, /^Item/, item, a); await pick(page, /^From$/, FULL); await holds(a, '3', '2', 'quantity first');
  await page.getByRole('button', { name: /^Add (a|another) line/ }).click(); await pick(page, /^Item/, item, b); await q(b).fill('4'); await holds(b, '', '4', 'the second line'); await q(a).fill('2'); await holds(a, '2', '', 'the first line less'); await holds(b, '1', '3', 'the second after it');
  await q(b).fill('12'); await expect(b.getByText('1 short: there isn’t enough here for this quantity.')).toBeVisible(); await expect(a.getByText(/short:/)).toHaveCount(0); await q(b).fill('4');
  await page.getByRole('button', { name: 'Remove line 1' }).click(); await expect(b).toHaveCount(0); await holds(a, '3', '1', 'the first line removed'); await expect(q(a)).toHaveValue('4');
  await pick(page, /^To$/, EMPTY); await page.getByRole('textbox', { name: /^Reason/ }).fill('E2E: moved'); await page.getByRole('button', { name: 'Transfer it' }).click(); await expect(page).toHaveURL(/\/stock\/transfers\/[0-9a-f-]{36}$/);
  const there = await call<{ batches: { batchNo: string; qty: string }[] }>(page.request, 'get', `/stock/on-hand?input=${encodeURIComponent(JSON.stringify({ itemId: s.itemId, locationId: empty, limit: 50 }))}`); N('moved', there.batches); expect(there.batches.map((x) => `${x.batchNo} ${Number(x.qty)}`)).toEqual(['Z1 3', 'A1 1']);
});

test('991-3 a serialised item is still picked by unit, and nothing is ticked for the person', async ({ page }) => {
  await page.goto('/stock/transfers/new'); const l = lineOf(page, 1); await pick(page, /^From$/, FULL); await pick(page, /^Item/, units.name, l); const group = l.getByRole('group', { name: 'Serial numbers' }); await expect(group.getByRole('checkbox')).toHaveCount(2); await expect(group.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await l.getByLabel('Quantity', { exact: true }).fill('5'); await page.waitForTimeout(300); await expect(group.getByRole('checkbox', { checked: true })).toHaveCount(0); N('serialised line', (await l.innerText()).slice(0, 500)); await expect(l.getByText(/short:/)).toHaveCount(0);
});

test('991-4 what is said at 320, 768 and 1366 px, light and dark, by keyboard', async ({ page }) => {
  test.setTimeout(180_000); const found: string[] = []; await page.goto('/stock/transfers/new'); const l = lineOf(page, 1), qty = l.getByLabel('Quantity', { exact: true }); await pick(page, /^Item/, item, l);
  for (const [name, place] of [['short', FULL], ['none', `Batch bare ${u}`]] as const) {
    await pick(page, /^From$/, place); await qty.fill('50'); await expect(l.getByText(name === 'short' ? /^\d+ short:/ : /^None at/)).toBeVisible();
    for (const to of ['light', 'dark'] as const) { await theme(page, to); for (const width of [320, 768, 1366]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(200);
      const side = await page.evaluate(() => { const r = document.documentElement, out: string[] = []; if (r.scrollWidth > r.clientWidth) out.push(`${r.scrollWidth - r.clientWidth}px sideways`); for (const e of document.querySelectorAll<HTMLElement>('#main .auth-notice, #main input')) { const b = e.getBoundingClientRect(); if (e.checkVisibility() && b.width > 1 && (b.left < 0 || b.right > r.clientWidth + 1)) out.push(`off the screen: ${e.innerText.slice(0, 40) || e.getAttribute('name') || ''}`); } return out; });
      found.push(...side.map((x) => `${name} ${width} ${to}: ${x}`)); if (width !== 768) found.push(...(await seriousA11yIssues(page)).map((x) => `${name} ${width} ${to}: ${String(x).slice(0, 200)}`)); await shot(page, `${name}-${width}-${to}.png`); } }
    await theme(page, 'light'); await page.setViewportSize({ width: 1366, height: 800 });
  }
  // By keyboard: the cursor stays in the quantity while the boxes fill, and Tab goes on to them.
  await pick(page, /^From$/, FULL); await qty.focus(); await qty.press('ControlOrMeta+a'); await page.keyboard.type('2'); await expect(l.getByLabel(/^From batch A1/)).toHaveValue('2'); await expect(qty).toBeFocused();
  await page.keyboard.press('Tab'); N('Tab goes to', await page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.labels?.[0]?.textContent ?? document.activeElement?.tagName)); expect(await main(page).count()).toBe(1); expect(found).toEqual([]);
});

test('991-5 one batch only, and the places named are the ones this person can list for themselves', async ({ browser, baseURL }) => {
  test.setTimeout(150_000); const store = `Odoo store ${s.u}`, named: Record<string, unknown> = {};
  for (const scope of ['all', 'own'] as const) {
    const role = `x_mover_${scope}`; await seedRole(role, `E2E mover ${scope}`, ['session:read', 'stock:read', 'stock:move', 'items:read', 'locations:read']); if (scope === 'own') await seedOwnScope(role, 'stock:read');
    const who = await seedPerson(role), api = await apiSignIn(baseURL!, who.email), ctx = await browser.newContext({ storageState: await api.storageState(), baseURL: baseURL! }), page = await ctx.newPage();
    try {
      await page.goto('/stock/transfers/new'); const l = lineOf(page, 1), q = l.getByLabel('Quantity', { exact: true }); await pick(page, /^From$/, store); await pick(page, /^Item/, item, l); await q.fill('4'); const one = l.getByLabel(/^From batch B1/); await expect(one).toHaveValue('4'); await expect(l.getByLabel(/^From batch /)).toHaveCount(1); await one.fill('3'); await q.fill('6'); await expect(one).toHaveValue('3');
      await pick(page, /^From$/, `Batch bare ${u}`); const none = l.getByText(/^None at/); await expect(none).toContainText('It is held at'); const text = await none.innerText();
      const rows = await call<{ items: { locationName: string; qty: string }[] }>(api, 'get', `/stock/positions?input=${encodeURIComponent(JSON.stringify({ filter: { itemId: s.itemId }, limit: 50 }))}`), may = rows.items.filter((x) => Number(x.qty) > 0).map((x) => x.locationName).toSorted();
      const says = (/held at (.*)\.$/.exec(text)?.[1] ?? '').split(', ').toSorted(); named[scope] = { says, may }; expect(says, scope).toEqual(may); expect(may).toContain(store);
    } finally { await ctx.close(); await api.dispose(); }
  }
  N('places named', named);
});
