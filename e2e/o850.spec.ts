// NOT COMMITTED to dev: PR 850 (RAD-273, a unit's page: its sale, warranty and jobs, and Find by serial or chassis number).
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page, Response } from '@playwright/test';
import { formatDate, quantityString, unitPriceString } from '@radcore/lib-common';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { postDocument, SOURCE_TABLE } from '../tools/stock-posting.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { batchId, behind, BUYER, CHASSIS, ids, item, seed, sell, u } from './o250.ts';
import { call, enc, main, sql, theme, today } from './o3.ts';
import { apiSignIn, seedOwnScope, seedPerson, seedReadyFile, seedRole, stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });
test.describe.configure({ timeout: 300_000 });
const SHOTS = process.env['CI'] ? 'e2e/shots' : 'D:/e2e-odoo3-pg5953/shots850';
const OLD_DAY = '2026-10-15', OLD_UNTIL = '2026-11-14'; // one month's cover: the last day is the day before
const ISSUE = 'The scooter stops after ten minutes, then the display shows E07 and it will not start again until it has cooled down; part MOTORCONTROLLERBOARDREVISION0000000000017';
type Unit = { id: string; serial: string; chassis: string };
type Doc = { id: string; number: string };
const units: Record<'sold' | 'old' | 'fresh' | 'delivered' | 'returned', Unit> = {} as never;
const sold = { invoice: {} as Doc, delivery: {} as Doc }, old = { invoice: {} as Doc, delivery: {} as Doc }, going = { delivery: {} as Doc }, back = { delivery: {} as Doc, id: '' };
const jobs: Doc[] = [];

const doc = (r: APIRequestContext, path: string, id: string) => call<Doc & { lines: { id: string }[] }>(r, 'get', `${path}/${id}?input=${enc({ id })}`);
async function chain(r: APIRequestContext, serial: string, batch: string, businessDate: string, bill: boolean) {
  const order = await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: ids.buyer, businessDate, notes: null, lines: [{ itemId: item('scooter').id, qty: '1', rate: '100.00', discountPercent: '0' }] });
  await call(r, 'post', `/sales/orders/${order.id}/confirm`, { id: order.id });
  const so = await doc(r, '/sales/orders', order.id);
  const dn = await call<{ id: string }>(r, 'post', '/sales/deliveries', { orderId: order.id, locationId: ids.store, businessDate, notes: null,
    lines: [{ orderLineId: so.lines[0]!.id, qty: '1', batches: [{ batchId: batch, qty: '1' }], serials: [serial] }] });
  await call(r, 'post', `/sales/deliveries/${dn.id}/post`, { id: dn.id });
  const delivery = await doc(r, '/sales/deliveries', dn.id);
  if (!bill) return { delivery, invoice: { id: '', number: '' } };
  const inv = await call<{ id: string }>(r, 'post', '/sales/invoices', { partyId: ids.buyer, businessDate, notes: null, shipTo: null, lines: [{ deliveryLineId: delivery.lines[0]!.id, qty: '1' }] });
  await call(r, 'post', `/sales/invoices/${inv.id}/post`, { id: inv.id });
  return { delivery, invoice: await doc(r, '/sales/invoices', inv.id) };
}

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  await seed(browser, baseURL!);
  const oldChassis = `MB4${u}9`, backChassis = `MB4${u}8`;
  const app = new pg.Pool({ connectionString: process.env['E2E_DATABASE_URL']!, max: 1 });
  try {
    await runInTransaction(createDatabase(app), { readOnly: false, isolation: 'read committed' }, { kind: 'system', name: 'e2e-seed-stock', permissions: [] }, randomUUID(), async (ctx) => {
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: '2026-10-10', ins: [{ itemId: item('scooter').id, locationId: ids.store,
        qty: quantityString().parse('2'), rate: unitPriceString().parse('30'), units: [oldChassis, backChassis].map((c) => ({ serialNo: `S${c}`, chassisNo: c })), batches: [{ batchNo: 'B0', qty: quantityString().parse('2') }] }] });
    });
  } finally { await app.end(); }
  await sql('update radcore.price_list_versions set in_force_from = $1 where in_force_from is not null', ['2026-04-01'], true); // a seed only, for the backdated sale
  await behind(browser, baseURL!, async (r) => {
    const { id: typeId } = await call<{ id: string }>(r, 'post', '/service/product-types', { name: `OB type ${u}` });
    await call(r, 'put', `/service/models/${item('scooter').id}`, { productTypeId: typeId, warrantyMonths: 1 });
    const b1 = await batchId(item('scooter').id, 'B1'), b0 = await batchId(item('scooter').id, 'B0');
    const s = await sell(r, item('scooter').id, ids.store, b1, '1', [`S${CHASSIS[0]!}`]);
    sold.invoice = await doc(r, '/sales/invoices', s.invoice.id); sold.delivery = await doc(r, '/sales/deliveries', s.delivery.id);
    going.delivery = (await chain(r, `S${CHASSIS[1]!}`, b1, today, false)).delivery;
    for (const issue of [ISSUE, 'Bell is loose']) jobs.push(await call<Doc>(r, 'post', '/jobs', { partyId: ids.buyer, customer: null, itemId: item('scooter').id, modelText: null, productTypeId: null, serialNo: `S${CHASSIS[0]!}`, colour: null,
      issue, note: null, itemsLeft: [], warranty: 'warranty', warrantyReason: null, photoIds: [], customerSignatureId: await seedReadyFile('job_signature'), receiverSignatureId: await seedReadyFile('job_signature') }));
    // A real return: delivered, then taken back into the store.
    back.delivery = (await chain(r, `S${backChassis}`, b0, today, false)).delivery;
    const lineId = (await doc(r, '/sales/deliveries', back.delivery.id)).lines[0]!.id;
    const ret = await call<{ id: string }>(r, 'post', '/sales/delivery-returns', { deliveryId: back.delivery.id, locationId: ids.store, businessDate: today, notes: null,
      lines: [{ deliveryLineId: lineId, qty: '1', batches: [{ batchId: b0, qty: '1' }], serials: [`S${backChassis}`] }] });
    await call(r, 'post', `/sales/delivery-returns/${ret.id}/post`, { id: ret.id });
    back.id = ret.id;
    // Last: with a bill past its credit days, the next sale would rightly need an override.
    Object.assign(old, await chain(r, `S${oldChassis}`, b0, OLD_DAY, true));
  });
  await sql(`update radcore.jobs set status = 'approval' where id = $1`, [jobs[0]!.id], true); // the longest stage name, for the layout only
  const rows = await sql('select id, serial_no, chassis_no from radcore.units where item_id = $1', [item('scooter').id]);
  const unit = (chassis: string): Unit => { const x = rows.find((y) => y['chassis_no'] === chassis)!; return { id: String(x['id']), serial: String(x['serial_no']), chassis }; };
  Object.assign(units, { sold: unit(CHASSIS[0]!), delivered: unit(CHASSIS[1]!), fresh: unit(CHASSIS[2]!), old: unit(oldChassis), returned: unit(backChassis) });
});

const h1 = (page: Page) => main(page).getByRole('heading', { level: 1 });
const fact = (page: Page, term: string) => main(page).locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');
const badges = (page: Page) => page.locator('.page-head .kit-badge');
const trailRow = (page: Page, name: string) => page.getByRole('table', { name: /^Trail/ }).getByRole('row', { name: new RegExp(name) });
const show = async (page: Page, x: Unit) => {
  await page.goto(`/stock/units/${x.id}`);
  await expect(h1(page)).toHaveText(`Unit ${x.serial}`);
  await expect(main(page).getByRole('heading', { name: 'Sale and warranty' })).toBeVisible();
};
/** A month on, less a day. */
const monthOn = (d: string) => { const [y, m, day] = d.split('-').map(Number) as [number, number, number]; const end = new Date(Date.UTC(y, m, 1)); const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  end.setUTCDate(Math.min(day, last) - 1); return end.toISOString().slice(0, 10); };
async function person(page: Page, baseURL: string, key: string, grants: string[], own: string[] = []) {
  await seedRole(key, `E2E ${key}`, ['session:read', ...grants]);
  for (const p of own) await seedOwnScope(key, p);
  const api = await apiSignIn(baseURL, (await seedPerson(key)).email);
  await page.context().addCookies((await api.storageState()).cookies);
  return api;
}
/** Everything the page fetched from this site, as text. */
function fetched(page: Page) {
  const got: { url: string; status: number; text: Promise<string> }[] = [];
  page.on('response', (r: Response) => { const type = r.headers()['content-type'] ?? ''; if (/json|html|x-component/.test(type)) got.push({ url: r.url(), status: r.status(), text: r.text().catch(() => '') }); });
  return got;
}
async function find(page: Page, text: string) {
  await page.getByRole('button', { name: 'Find', exact: true }).click();
  const d = page.getByRole('dialog', { name: 'Search' });
  const answered = page.waitForResponse((r) => r.url().endsWith('/api/search/find') && (r.request().postData() ?? '').includes(JSON.stringify(text).slice(1, -1)));
  await d.getByRole('searchbox').fill(text);
  await answered;
  await expect(d.locator('p[role="status"]')).not.toHaveText('');
  return d;
}

test('850-1 Find: a unit by serial, by chassis number, with spaces and hyphens, and by its last digits', async ({ page }) => {
  await page.goto('/');
  const c = units.sold.chassis, tail = c.slice(-5);
  for (const text of [units.sold.serial, c, c.toLowerCase(), `${c.slice(0, 3)} ${c.slice(3, 6)}-${c.slice(6)}`, tail]) await test.step(text, async () => {
    const d = await find(page, text);
    const hit = d.locator(`a[href="/stock/units/${units.sold.id}"]`);
    await expect(hit).toHaveCount(1);
    await expect(hit).toContainText(units.sold.serial);
    await expect(hit).toContainText(c);
    await expect(hit).not.toContainText(BUYER);
    if (text === c) { await hit.focus(); await page.keyboard.press('Enter'); } else await hit.click();
    await expect(d).toBeHidden();
    await expect(h1(page)).toHaveText(`Unit ${units.sold.serial}`);
    await page.goto('/');
  });
  const d = await find(page, BUYER);
  await expect(d.locator('a[href^="/stock/units/"]')).toHaveCount(0);
});

test('850-2 a sold unit under warranty, with jobs: the facts, and each link opens its own record', async ({ page }) => {
  await show(page, units.sold);
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.getByRole('navigation', { name: 'You are here' })).toContainText(units.sold.serial);
  await expect(badges(page)).toHaveText(['Sold', 'Under warranty']);
  await expect(fact(page, 'Owner')).toHaveText(BUYER);
  await expect(fact(page, 'Invoice')).toHaveText(sold.invoice.number);
  await expect(fact(page, 'Delivery')).toHaveText(sold.delivery.number);
  await expect(fact(page, 'Sale date')).toHaveText(formatDate(today));
  await expect(fact(page, 'Warranty')).toHaveText(`Under warranty until ${formatDate(monthOn(today))}`);
  await expect(fact(page, 'Chassis number')).toHaveText(units.sold.chassis);
  const table = page.getByRole('table', { name: 'Service jobs' });
  await expect(table.getByRole('row')).toHaveCount(3);
  await expect(table.getByRole('row').nth(1), 'newest first').toContainText(jobs[1]!.number);
  await expect(table.getByRole('row').nth(2)).toContainText('Waiting for approval');
  await expect(table.getByRole('row').nth(2)).toContainText(ISSUE);
  const links: [string, ReturnType<Page['locator']>, string, string][] = [
    ['buyer', fact(page, 'Owner').getByRole('link'), `/admin/parties/${ids.buyer}`, BUYER],
    ['invoice', fact(page, 'Invoice').getByRole('link'), `/sales/invoices/${sold.invoice.id}`, sold.invoice.number],
    ['delivery', fact(page, 'Delivery').getByRole('link'), `/sales/deliveries/${sold.delivery.id}`, sold.delivery.number],
    ['job', table.getByRole('link', { name: jobs[0]!.number }), `/workshop/jobs/${jobs[0]!.id}`, jobs[0]!.number],
    ['other job', table.getByRole('link', { name: jobs[1]!.number }), `/workshop/jobs/${jobs[1]!.id}`, jobs[1]!.number],
    ['trail', trailRow(page, 'Delivered').getByRole('link'), `/sales/deliveries/${sold.delivery.id}`, sold.delivery.number],
  ];
  for (const [name, link, path, says] of links) await test.step(name, async () => {
    await show(page, units.sold);
    await link.click();
    await page.waitForURL((x) => x.pathname === path);
    await expect(h1(page)).toBeVisible();
    await expect(main(page)).toContainText(says);
  });
});

test('850-3 out of warranty, not sold, and delivered but not billed', async ({ page }) => {
  await show(page, units.old);
  await expect(badges(page)).toHaveText(['Sold', 'Out of warranty']);
  await expect(fact(page, 'Owner')).toHaveText(BUYER);
  await expect(fact(page, 'Invoice').getByRole('link')).toHaveAttribute('href', `/sales/invoices/${old.invoice.id}`);
  await expect(fact(page, 'Sale date')).toHaveText(formatDate(OLD_DAY));
  await expect(fact(page, 'Warranty')).toHaveText(`Out of warranty (covered until ${formatDate(OLD_UNTIL)})`);
  await expect(main(page)).toContainText('No service jobs on this unit.');

  await show(page, units.fresh);
  await expect(badges(page)).toHaveText(['In stock']);
  await expect(fact(page, 'Warranty')).toHaveText('Not sold yet');
  for (const f of ['Owner', 'Invoice', 'Delivery', 'Sale date']) await expect(fact(page, f)).toHaveCount(0);
  await expect(trailRow(page, 'Received')).toBeVisible();

  await show(page, units.delivered);
  await expect(badges(page)).toHaveText(['Sold']);
  await expect(fact(page, 'Owner')).toHaveText(BUYER);
  await expect(fact(page, 'Invoice')).toHaveCount(0);
  await expect(fact(page, 'Delivery')).toHaveText(going.delivery.number);
  await expect(fact(page, 'Sale date')).toHaveText('Not invoiced yet');
  await expect(fact(page, 'Warranty')).toHaveText('Starts when it’s invoiced');
});

test('850-9 a unit really returned: back with us, no buyer, and the trail still opens the old delivery and the return', async ({ page }) => {
  await show(page, units.returned);
  console.log('RETURNED', (await main(page).innerText()).replace(/\s+/g, ' '));
  await expect(badges(page)).toHaveText(['In stock']);
  await expect(fact(page, 'Owner')).toHaveCount(0);
  await expect(main(page)).not.toContainText(BUYER);
  const links = main(page).locator('.unit-trail a[href*="/sales/"]');
  await expect(links).toHaveCount(2);
  for (const id of [back.delivery.id, back.id]) {
    await show(page, units.returned);
    await main(page).locator(`.unit-trail a[href$="${id}"]`).click();
    await expect(h1(page)).toBeVisible();
    await expect(main(page)).toContainText(BUYER);
  }
});

test('850-10 on a phone the trail’s facts carry their names; on a desktop the column heads do', async ({ page }) => {
  for (const width of [768, 360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await show(page, units.sold);
    await expect(trailRow(page, 'Received'), String(width)).toHaveAccessibleName(/Place: .*OB store/);
    await expect(trailRow(page, 'Delivered'), String(width)).toHaveAccessibleName(/Condition: New.*Document: Open it/);
  }
  await page.setViewportSize({ width: 1366, height: 800 });
  await show(page, units.sold);
  await expect(trailRow(page, 'Received')).not.toHaveAccessibleName(/Place:/);
  await expect(page.getByRole('columnheader', { name: 'Place' })).toBeVisible();
});

test.describe('someone else', () => {
  test.use({ storageState: { cookies: [], origins: [] }, expectedStatuses: [403, 404] });

  test('850-4 stock only: no buyer and no document, on the page or in what it fetched; the addresses refuse', async ({ page, baseURL }) => {
    const api = await person(page, baseURL!, 'unit_stock', ['stock:read']);
    const got = fetched(page);
    await page.goto('/');
    const d = await find(page, units.sold.chassis);
    await d.locator(`a[href="/stock/units/${units.sold.id}"]`).click();
    for (const x of [units.sold, units.old, units.delivered, units.returned]) await test.step(x.serial, async () => {
      await show(page, x);
      if (x === units.returned) await expect(fact(page, 'Owner')).toHaveCount(0);
      else await expect(fact(page, 'Owner')).toHaveText('You don’t have the right to see who bought it');
      for (const f of ['Invoice', 'Delivery']) await expect(fact(page, f)).toHaveCount(0);
      await expect(page.getByRole('table', { name: 'Service jobs' })).toHaveCount(0);
      await expect(main(page)).not.toContainText('service jobs');
      await expect(trailRow(page, 'Delivered')).toBeVisible();
      await expect(main(page).locator('a[href*="/sales/"], a[href*="/admin/parties"], a[href*="/workshop/"]')).toHaveCount(0);
      await page.waitForLoadState('networkidle');
    });
    await expect(badges(page)).toHaveText(['In stock']);
    await page.goto('/');
    const byName = await find(page, BUYER);
    await expect(byName.getByRole('listitem')).toHaveCount(0);
    // Nothing they were sent names the buyer or a document. (The trail does carry the delivery's id; said in the verdict.)
    const secrets = { buyer: BUYER, buyerId: ids.buyer, invoice: sold.invoice.number, invoiceId: sold.invoice.id, delivery: sold.delivery.number, oldInvoice: old.invoice.number, oldInvoiceId: old.invoice.id, backDelivery: back.delivery.number, job: jobs[0]!.number, deliveryId: sold.delivery.id };
    const leaks: string[] = [];
    let ids_ = 0;
    for (const g of got) { const text = await g.text; for (const [k, v] of Object.entries(secrets)) if (text.includes(v)) { if (k === 'deliveryId') ids_ += 1; else if (!(k === 'buyer' && g.url.endsWith('/search/find') && !text.includes('"hits":[{'))) leaks.push(`${k} in ${g.url}`); } }
    console.log('FETCHED', got.length, 'delivery id seen in', ids_, 'refused', got.filter((g) => g.status >= 400).map((g) => new URL(g.url).pathname));
    expect(leaks).toEqual([]);
    expect(got.filter((g) => g.status >= 400).map((g) => g.url), 'the unit page asks for nothing it is refused').toEqual([]);
    for (const path of [`/sales/deliveries/${sold.delivery.id}`, `/sales/invoices/${sold.invoice.id}`, `/parties/${ids.buyer}`, `/jobs/${jobs[0]!.id}`]) {
      const res = await api.get(`/api${path}`);
      expect(res.status(), path).toBe(403);
      expect(await res.text(), path).not.toContain(BUYER);
    }
    await page.goto(`/sales/deliveries/${sold.delivery.id}`);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('body')).not.toContainText(BUYER);
    await expect(page.locator('body')).not.toContainText(sold.delivery.number);
        await api.dispose();
  });

  test('850-5 no service rights: the page opens with its sale and without the jobs', async ({ page, baseURL }) => {
    const api = await person(page, baseURL!, 'unit_sales', ['stock:read', 'sales:read', 'parties:read']);
    const got = fetched(page);
    await show(page, units.sold);
    await expect(fact(page, 'Owner').getByRole('link')).toHaveText(BUYER);
    await expect(fact(page, 'Invoice').getByRole('link')).toHaveText(sold.invoice.number);
    await expect(fact(page, 'Warranty')).toContainText('Under warranty until');
    await expect(main(page)).not.toContainText(/service jobs/i);
    await expect(main(page)).not.toContainText(jobs[0]!.number);
    await page.waitForLoadState('networkidle');
    for (const g of got) expect(await g.text, g.url).not.toContain(ISSUE);
    expect(got.filter((g) => g.status >= 400).map((g) => g.url)).toEqual([]);
    await api.dispose();
  });

  test('850-6 a seller who sees only their own sales, and someone without the parties right', async ({ page, baseURL }) => {
    const api = await person(page, baseURL!, 'unit_own', ['stock:read', 'sales:read', 'parties:read'], ['sales:read']);
    const got = fetched(page);
    await show(page, units.sold);
    await expect(fact(page, 'Owner')).toHaveText('You don’t have the right to see who bought it');
    await expect(main(page).locator('a[href*="/sales/"], a[href*="/admin/parties"]')).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    for (const g of got) for (const v of [BUYER, sold.invoice.number, sold.delivery.number]) expect(await g.text, g.url).not.toContain(v);
    await show(page, units.returned);
    await main(page).locator(`.unit-trail a[href$="${back.delivery.id}"]`).click();
    await page.waitForURL((x) => x.pathname === `/sales/deliveries/${back.delivery.id}`);
    await page.waitForLoadState('networkidle');
    console.log('REFUSED LINK', (await main(page).innerText()).replace(/\s+/g, ' ').slice(0, 300));
    await expect(page.locator('body')).not.toContainText(BUYER);
    await expect(page.locator('body')).not.toContainText(back.delivery.number);
    await api.dispose();
    await page.context().clearCookies();
    const other = await person(page, baseURL!, 'unit_noparty', ['stock:read', 'sales:read']);
    await show(page, units.sold);
    await expect(fact(page, 'Owner')).toHaveText(BUYER);
    await expect(fact(page, 'Owner').getByRole('link')).toHaveCount(0);
    await fact(page, 'Invoice').getByRole('link').click();
    await page.waitForURL((x) => x.pathname === `/sales/invoices/${sold.invoice.id}`);
    await expect(main(page)).toContainText(sold.invoice.number);
    await other.dispose();
  });
});

test.describe('when the sale can’t be read', () => {
  test.use({ expectedStatuses: [500] });
  test('850-7 the unit still shows, says so, and Try again brings it back', async ({ page }) => {
    let down = true;
    await page.route(/\/api\/service\/units\//, (r) => (down ? r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal', message: 'x', issues: [], requestId: 'e2e' }) }) : r.continue()));
    await page.goto(`/stock/units/${units.sold.id}`);
    await expect(main(page).getByRole('alert')).toContainText('Couldn’t load its sale, warranty and jobs.', { timeout: 30_000 });
    await expect(h1(page)).toHaveText(`Unit ${units.sold.serial}`);
    await expect(fact(page, 'Chassis number')).toHaveText(units.sold.chassis);
    await expect(trailRow(page, 'Delivered')).toBeVisible();
    down = false;
    await main(page).getByRole('alert').getByRole('button').click();
    await expect(fact(page, 'Owner')).toHaveText(BUYER);
  });
});

/** What is wrong with how the page lies: sideways, badges out of their card, a date on two lines, words over words. */
const layout = (page: Page) => page.evaluate(() => {
  const odd: string[] = [], root = document.querySelector('#main')!, wide = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > wide) odd.push(`sideways ${document.documentElement.scrollWidth - wide}`);
  for (const b of root.querySelectorAll('.kit-badge')) {
    const r = b.getBoundingClientRect(), c = b.closest('.kit-card, .kit-table, .page-head')!.getBoundingClientRect();
    if (r.left < c.left || r.right > c.right || r.top < c.top || r.bottom > c.bottom || r.right > wide) odd.push(`badge ${b.textContent} outside its card`);
  }
  for (const s of root.querySelectorAll('.kit-table, .kit-table *')) if (s.scrollWidth > s.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(s).overflowX)) odd.push(`${s.className} scrolls inside by ${s.scrollWidth - s.clientWidth}`);
  const words: { text: string; r: DOMRect }[] = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) {
    const text = n.textContent ?? '', el = n.parentElement!;
    if (text.trim() === '' || el.closest('.unit-label') !== null || getComputedStyle(el).visibility === 'hidden' || el.closest('thead') !== null && getComputedStyle(el.closest('thead')!).position === 'absolute') continue;
    const range = document.createRange(); range.selectNodeContents(n);
    for (const r of range.getClientRects()) words.push({ text: text.slice(0, 40), r });
    for (const m of text.matchAll(/\d\d-\d\d-\d{4}(,? \d\d:\d\d(:\d\d)?( [ap]m)?)?/gi)) {
      range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length);
      if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) {
        range.setEnd(n, m.index + 10);
        const inside = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1;
        // A moment's time may go under its date (agreed with the coordinator); a date broken inside itself may not.
        if (inside) odd.push(`the date itself: ${m[0]} in ${el.closest('table')?.querySelector('caption')?.textContent ?? el.closest('dl, section, div')?.className ?? ''}`);
      }
    }
  }
  words.forEach((a, i) => words.slice(i + 1).forEach((b) => {
    const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
    if (w > 2 && h > 6) odd.push(`"${a.text}" over "${b.text}"`);
  }));
  for (const b of root.querySelectorAll('.unit-jobs .kit-badge')) if (b.getBoundingClientRect().height > 30) odd.push(`badge ${b.textContent} on two lines`);
  return odd;
});

test('850-8 how it lies at 1366, 768, 360 and 320 px, light and dark', async ({ page, pageProblems, browserName }) => {
  const odd: string[] = [];
  let pictures = 0;
  for (const k of ['sold', 'old', 'returned'] as const) for (const width of [1366, 1024, 800, 768, 360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await show(page, units[k]);
    await page.waitForLoadState('networkidle');
    odd.push(...(await layout(page)).map((o) => `${k} at ${width}: ${o}`));
    if (![1024, 800, 768].includes(width)) {
      await expectAccessible(page);
      if (k !== 'returned') {
        await theme(page, 'Dark');
        await expectAccessible(page);
        odd.push(...(await layout(page)).map((o) => `${k} at ${width}, dark: ${o}`));
        await page.screenshot({ path: `${SHOTS}/unit-${browserName}-${k}-${width}-dark.png`, fullPage: true }); pictures += 1;
        await theme(page, 'Light');
      }
    }
    await page.screenshot({ path: `${SHOTS}/unit-${browserName}-${k}-${width}.png`, fullPage: true }); pictures += 1;
  }
  console.log('LAYOUT', browserName, JSON.stringify(odd));
  // WebKit logs one blocked-stylesheet pair for each picture Playwright takes; nothing else is let through.
  const css = pageProblems.filter((p) => /Refused to apply a stylesheet|style-src-elem blocked inline/.test(p));
  if (browserName === 'webkit') { expect(css.length).toBeLessThanOrEqual(2 * pictures); pageProblems.splice(0, pageProblems.length, ...pageProblems.filter((p) => !css.includes(p))); }
  expect(odd).toEqual([]);
});
