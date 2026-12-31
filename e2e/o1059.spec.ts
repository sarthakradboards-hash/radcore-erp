// Test round only (#1059, D-065): one serial spelled two ways, on receipts, in opening stock and on a found unit. Made-up data.
import type { Browser, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, call, enc, sql, today } from './o3.ts';
import { approve, behind, ids, seed, STORE, u } from './o250.ts';
import { seedReadyFile, stateFor, withDb } from './people.ts';
import { openYearFor } from './seed-stock.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000, expectedStatuses: [409, 422] });
test.describe.configure({ mode: 'serial', timeout: 240_000 });
const say = (what: string, v: unknown) => console.log(`O1059 ${what} => ${JSON.stringify(v)}`);
const it: Record<string, string> = {}, lineOf: Record<string, string> = {}; let order = '';
const held = async (item: string) => (await sql('select serial_no from radcore.units where item_id = $1 order by serial_no', [it[item]])).map((r) => r['serial_no']);
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!);
  await behind(browser, baseURL!, async (r, o) => {
    const { id: categoryId } = await call<{ id: string }>(r, 'post', '/item-categories', { name: `SN goods ${u}` });
    for (const k of ['one', 'other', 'open']) it[k] = (await call<{ id: string }>(r, 'post', '/items', { sku: `SN${k}-${u}`, name: `SN ${k} ${u}`, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: true, hasChassis: false, purchasePrice: '30' })).id;
    order = (await call<{ id: string }>(r, 'post', '/purchasing/orders', { supplierId: ids.supplier, businessDate: today, expectedBy: null, notes: null, lines: ['one', 'other', 'open'].map((k) => ({ itemId: it[k], qty: '9', rate: '30' })) })).id;
    const asked = await call<{ approvalId: string | null }>(r, 'post', `/purchasing/orders/${order}/place`, {}); if (asked.approvalId !== null) await approve(o, 'purchase-order', order);
    const po = await call<{ lines: { id: string; itemId: string }[] }>(r, 'get', `/purchasing/orders/${order}?input=${enc({ id: order })}`); for (const k of ['one', 'other', 'open']) lineOf[k] = po.lines.find((l) => l.itemId === it[k])!.id;
  }); });
/** An arrival of `qty` of one item, its QC form open with a box for each serial. */
async function arrive(page: Page, browser: Browser, baseURL: string, k: string, qty: number) {
  const id = await behind(browser, baseURL, async (r) => (await call<{ id: string }>(r, 'post', '/purchasing/receipts', { orderId: order, businessDate: today, locationId: ids.store, supplierRef: null, notes: null, lines: [{ orderLineId: lineOf[k], received: String(qty) }] })).id);
  await page.goto(`/purchases/receipts/${id}/qc`); for (let n = 0; n < qty; n += 1) await btn(page, 'Add a unit').click(); return id;
}
const serial = (p: Page, n = 1) => p.getByRole('group', { name: new RegExp(`^Unit ${n}\\b`) }).getByLabel('Serial number');
const posted = (p: Page) => expect(p).toHaveURL(/\/purchases\/receipts\/[0-9a-f-]{36}\?validated=.+/);
/** Validates and answers what the form says: the box's own words and the form's. */
async function refused(p: Page, n = 1) {
  const answer = p.waitForResponse((r) => r.request().method() === 'POST' && /\/purchasing\/receipts\/[^/]+\/post$/.test(new URL(r.url()).pathname));
  await btn(p, 'Validate').click(); const res = await answer; expect(res.status()).toBe(422); await expect(serial(p, n)).toHaveAttribute('aria-invalid', 'true');
  return { box: await serial(p, n).evaluate((e) => (e.getAttribute('aria-describedby') ?? '').split(' ').map((i) => document.getElementById(i)?.textContent ?? '').join(' ').trim()), form: await p.locator('form .kit-form-alert').allInnerTexts(), cursor: await serial(p, n).evaluate((e) => document.activeElement === e) };
}

test('1059 receipts: the same serial spelled other ways, twice in one, on another item, and a new one', async ({ page, browser, baseURL }) => {
  await arrive(page, browser, baseURL!, 'one', 1); await serial(page).fill('AB-1234'); await btn(page, 'Validate').click(); await posted(page); expect(await held('one')).toEqual(['AB-1234']);
  const second = await arrive(page, browser, baseURL!, 'one', 1);
  for (const spelled of ['AB1234', 'A-B1234', 'ab-12-34', 'AB 1234']) { await serial(page).fill(spelled); const said = await refused(page); say(`"${spelled}" while AB-1234 is held`, said); expect(said.box).toContain('This item already has AB-1234. Type it that way if it’s the same unit.'); await expect(serial(page)).toHaveValue(spelled); }
  await page.setViewportSize({ width: 390, height: 800 }); await expectAccessible(page); await serial(page).scrollIntoViewIfNeeded(); await page.screenshot({ path: 'e2e/shots/o1059-refused-390.png' }); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0); await page.setViewportSize({ width: 1366, height: 800 });
  await serial(page).fill('AB-1234'); say('"AB-1234" as it is held', await refused(page));
  expect(await held('one')).toEqual(['AB-1234']); expect((await sql('select status from radcore.goods_receipts where id = $1', [second]))[0]!['status']).toBe('draft');
  await serial(page).fill('AB-1235'); await btn(page, 'Validate').click(); await posted(page); expect(await held('one')).toEqual(['AB-1234', 'AB-1235']);
  await arrive(page, browser, baseURL!, 'one', 2); await serial(page, 1).fill('CD-77'); await serial(page, 2).fill('CD77'); const twice = await refused(page, 2); say('CD-77 and CD77 in one receipt', twice); expect(await held('one')).toHaveLength(2);
  await serial(page, 2).fill('CD-78'); await btn(page, 'Validate').click(); await posted(page); expect(await held('one')).toEqual(['AB-1234', 'AB-1235', 'CD-77', 'CD-78']);
  await arrive(page, browser, baseURL!, 'other', 1); await serial(page).fill('AB1234'); await btn(page, 'Validate').click(); await posted(page); expect(await held('other')).toEqual(['AB1234']);
});

test('1059 a unit found on an adjustment', async ({ browser, baseURL }) => {
  await behind(browser, baseURL!, async (r) => { for (const s of ['AB1234', 'EE-1']) {
    const res = await r.post('/api/stock/adjustments', { headers: { 'idempotency-key': crypto.randomUUID(), origin: baseURL! }, data: { locationId: ids.store, businessDate: today, reason: 'E2E: found on a shelf', lines: [{ itemId: it['one'], direction: 'in', qty: '1', condition: 'new', batches: [{ batchId: null, qty: '1' }], serials: [{ serialNo: s, chassisNo: null }] }] } });
    say(`found ${s}`, [res.status(), (await res.text()).slice(0, 400)]); } });
});

test('1059 opening stock: the same spellings, twice in one row, and new ones brought in', async ({ page, browser, baseURL }) => {
  const first = `${today.slice(0, 7)}-01`, before = new Date(Date.parse(`${first}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  await openYearFor(before); await behind(browser, baseURL!, async (_r, o) => { await call(o, 'put', '/settings/accounts.cut_over_date', { value: first, reason: 'E2E: cut-over' }); });
  // The step before this one, as if the items had been imported.
  const file = await seedReadyFile('import'); await withDb((db) => db.query("insert into radcore.import_runs (step, file_id, commit, status, sha256, rows) values ('sales.vyapar-items', $1, true, 'committed', $2, 1)", [file, 'a'.repeat(64)]));
  const other = await browser.newContext({ storageState: stateFor('accounts'), baseURL: baseURL! }), p = await other.newPage(); void page;
  try {
    await p.goto('/accounts/vyapar'); const step = p.getByRole('region', { name: 'Step 3: Opening stock' });
    const check = async (name: string, k: string, serials: string) => { const csv = `SKU,Place,Quantity,Value,Serials,Chassis\nSN${k}-${u},OBS-${u},${serials.split(';').length},100.00,${serials},\n`;
      await step.getByLabel('Opening stock file').setInputFiles({ name: `${name}.csv`, mimeType: 'text/csv', buffer: Buffer.from(csv) }); await expect(step.getByText(`${name}.csv is uploaded.`)).toBeVisible({ timeout: 45_000 });
      await btn(p, 'Check the opening stock file').click(); await expect(step.getByRole('heading', { name: `The check of ${name}.csv` })).toBeVisible({ timeout: 30_000 }); await expect(step.getByText(/No problems|The check found problems/)).toBeVisible({ timeout: 60_000 });
      const rows = await step.locator('tbody tr').allInnerTexts(); say(`opening ${serials}`, rows.length > 0 ? rows : await step.getByText(/No problems/).innerText()); return rows.join(' '); };
    for (const s of ['AB1234', 'A-B1234']) expect(await check(`as-${s}`, 'one', `${s};ZZ-1`)).toContain('This item already has AB-1234. Type it that way if it’s the same unit.');
    await p.setViewportSize({ width: 390, height: 800 }); expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0); await step.locator('tbody').scrollIntoViewIfNeeded(); await p.screenshot({ path: 'e2e/shots/o1059-opening-390.png' }); await p.setViewportSize({ width: 1366, height: 800 });
    expect(await check('same', 'one', 'AB-1234;ZZ-1')).toContain('already has serial AB-1234'); expect(await check('twice', 'open', 'EF-10;EF10')).toContain('is on this item twice');
    expect(await check('new', 'open', 'EF-10;EF-11')).toBe('');
    await step.getByRole('button', { name: 'Import 1 row' }).click(); await p.getByRole('dialog').getByRole('button', { name: 'Import 1 row' }).click(); await expect(step.getByText('Saved, and waiting for approval. Nothing is posted yet.')).toBeVisible({ timeout: 60_000 });
  } finally { await other.close(); }
  const [doc] = await sql("select id from radcore.opening_balances where kind = 'stock' and status = 'draft'"); await behind(browser, baseURL!, async (_r, o) => { await approve(o, 'opening-balances', String(doc!['id'])); }); expect(await held('open')).toEqual(['EF-10', 'EF-11']);
});

test('1059 what opening stock brought in is known to a receipt', async ({ page, browser, baseURL }) => {
  await arrive(page, browser, baseURL!, 'open', 1); await serial(page).fill('EF10'); const said = await refused(page); say('EF10 on a receipt after the opening', said); expect(said.box).toContain('This item already has EF-10.');
  await serial(page).fill('EF-12'); await btn(page, 'Validate').click(); await posted(page); expect(await held('open')).toEqual(['EF-10', 'EF-11', 'EF-12']);
});
