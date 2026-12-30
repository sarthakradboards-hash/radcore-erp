// NOT COMMITTED: PR 823 (RAD-277, one page header and frame; the breadcrumb is the one way back).
import type { Page } from '@playwright/test';
import { NAV } from '../apps/web/components/shell/nav.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { allowed } from '../apps/web/components/shell/nav.ts';
import { batchId, behind, ids, item, seed, sell, u } from './o250.ts';
import { call, main, narrow, sql, today } from './o3.ts';
import { seedReadyFile, stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });
test.describe.configure({ timeout: 900_000 });
const SHOTS = 'e2e/shots';
const areas = NAV.filter((n) => n.label !== 'nav.home').map((n) => n.label);
const LISTS = ['/accounts/expenses', '/accounts/payments', '/purchases/bills', '/purchases/orders', '/purchases/receipts', '/purchases/returns', '/sales/bookings', '/sales/credit-notes',
  '/sales/deliveries', '/sales/delivery-returns', '/sales/invoices', '/sales/orders', '/sales/quotes', '/stock/adjustments', '/stock/counts', '/stock/job-work', '/stock/transfers'];
const NEW = ['/accounts/expenses', '/accounts/journal', '/crm/leads', '/purchases/bills', '/purchases/orders', '/purchases/receipts', '/purchases/returns', '/sales/bookings', '/sales/credit-notes',
  '/sales/deliveries', '/sales/delivery-returns', '/sales/invoices', '/sales/orders', '/sales/quotes', '/sales/test-rides', '/stock/adjustments', '/stock/counts', '/stock/job-work', '/stock/transfers']
  .map((l) => ({ list: l, url: `${l}/new` })).concat([{ list: '/sales/invoices', url: '/sales/invoices/new-items' }, { list: '/stock/job-work', url: '/stock/job-work/receipts' }]);
const records: { list: string; url: string }[] = [];

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(400_000);
  await seed(browser, baseURL!);
  const b1 = await batchId(item('plain').id, 'B1');
  await behind(browser, baseURL!, async (r, own) => {
    await call(own, 'put', '/purchasing/order-limits', { role: 'admin', maxTotal: '1000000.00', reason: 'E2E: may place' });
    const put = (list: string, id: string) => { expect(id, list).toBeTruthy(); records.push({ list, url: `${list}/${id}` }); };
    const made = async (list: string, path: string, data: unknown) => { const { id } = await call<{ id: string }>(r, 'post', path, data); put(list, id); return id; };
    const lines = [{ itemId: item('plain').id, qty: '1', rate: '100.00', discountPercent: '0' }];
    const sale = await sell(r, item('plain').id, ids.store, b1, '1');
    put('/sales/invoices', sale.invoice.id); put('/sales/orders', sale.order.id); put('/sales/deliveries', sale.delivery.id);
    await made('/sales/quotes', '/sales/quotes', { partyId: ids.buyer, businessDate: today, validUntil: null, notes: null, lines });
    const inv = await call<{ lines: { id: string }[] }>(r, 'get', `/sales/invoices/${sale.invoice.id}`);
    await made('/sales/credit-notes', '/sales/credit-notes', { invoiceId: sale.invoice.id, kind: 'value', businessDate: today, locationId: null, reason: 'E2E: a rebate', refund: null, lines: [{ invoiceLineId: inv.lines[0]!.id, taxable: '10.00' }] });
    put('/admin/items', item('plain').id); put('/admin/parties', ids.buyer); put('/accounts/collect', ids.buyer);
    put('/admin/roles', 'admin');
    put('/admin/price-lists', String((await sql('select id from radcore.price_lists limit 1'))[0]!['id']));
    put('/accounts/journal', String((await sql('select id from radcore.journal_entries limit 1'))[0]!['id']));
    await made('/crm/leads', '/leads', { name: `Lead ${u}`, phone: `+9198${String(Date.now()).slice(-8)}`, source: 'walk_in' });
    await made('/hr/employees', '/hr/employees', { code: `E-${u}`, name: `Asha ${u}` });
    await made('/stock/counts', '/stock/counts', { locationId: ids.back, countedAt: new Date(Date.now() - 60_000).toISOString(), businessDate: today, reason: 'E2E: count', lines: [{ itemId: item('credit').id, batchId: await batchId(item('credit').id, 'B9'), qty: '4', serials: [] }] });
    await made('/stock/transfers', '/stock/transfers', { fromId: ids.store, toId: ids.back, businessDate: today, reason: 'E2E: move', lines: [{ itemId: item('plain').id, qty: '1', batches: [{ batchId: b1, qty: '1' }], serials: [] }] });
    const money = await call<{ items: { id: string; cash: boolean }[] }>(r, 'get', `/money-accounts?input=${encodeURIComponent('{}')}`);
    await made('/accounts/payments', '/payments', { kind: 'receipt', partyId: ids.buyer, businessDate: today, amount: '10.00', accountId: money.items.find((a) => !a.cash)!.id });
    const po = await made('/purchases/orders', '/purchasing/orders', { supplierId: ids.supplier, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId: item('bought').id, qty: '1.000', rate: '100.00' }] });
    await call(r, 'post', `/purchasing/orders/${po}/place`, {});
    const placed = await call<{ lines: { id: string }[] }>(r, 'get', `/purchasing/orders/${po}`);
    const grn = await made('/purchases/receipts', '/purchasing/receipts', { orderId: po, businessDate: today, locationId: ids.store, rejectsLocationId: ids.rejects, supplierRef: null, notes: null, lines: [{ orderLineId: placed.lines[0]!.id, received: '1.000' }] });
    const got = await call<{ lines: { id: string }[] }>(r, 'get', `/purchasing/receipts/${grn}`);
    await call(r, 'post', `/purchasing/receipts/${grn}/post`, { lines: [{ lineId: got.lines[0]!.id, batches: [{ batchNo: null, accepted: '1.000', rejected: '0.000' }], rejectReason: null, serials: [] }] });
    await made('/purchases/bills', '/purchasing/bills', { supplierId: ids.supplier, businessDate: today, supplierInvoiceNumber: `S/${u}`, supplierInvoiceDate: today, supplierGstin: null, statedTotal: '100.00',
      fileId: await seedReadyFile('purchase_bill'), notes: null, lines: [{ kind: 'goods', poLineId: placed.lines[0]!.id, receiptLineId: got.lines[0]!.id, qty: '1.000', rate: '100.00' }] });
  });
});
const trail = (page: Page) => page.getByRole('navigation', { name: 'You are here' });
const h1 = (page: Page) => main(page).getByRole('heading', { level: 1 });
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const box = async (l: ReturnType<Page['locator']>) => (await l.boundingBox())!;

/** One way back: the trail's link to the list, no second one, and Enter on it gets there. */
async function oneWayBack(page: Page, list: string, where: string) {
  await expect(h1(page), where).toBeVisible();
  const link = trail(page).getByRole('link');
  await expect(link, where).toHaveAttribute('href', list);
  await expect(main(page).getByRole('link', { name: /^(Back to|All )/ }), where).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(link, `${where} at 320`).toBeInViewport({ ratio: 1 });
  await expect.poll(() => sideways(page), `${where} sideways at 320`).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1366, height: 768 });
  await link.press('Enter');
  await page.waitForURL((u) => u.pathname === list);
  await expect(h1(page), `${where} back`).toBeVisible();
}

test('new pages: the trail is the one way back', async ({ page }) => {
  for (const { list, url } of NEW) { await page.goto(url); await oneWayBack(page, list, url); }
});

test('record pages of every module: the trail is the one way back', async ({ page }) => {
  const bad: string[] = [];
  for (const { list, url } of records) await test.step(url, async () => {
    try {
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      await expect(page.locator('h1'), url).toHaveCount(1);
      await expectAccessible(page);
      await narrow(page);
      await oneWayBack(page, list, url);
    } catch (e) { bad.push(`${url}: ${String(e).slice(0, 300)}`); await page.setViewportSize({ width: 1366, height: 768 }); }
  });
  console.log('RECORDS', records.length, JSON.stringify(bad));
  expect(bad).toEqual([]);
});

test('a record that is not there keeps its own way back', async ({ page, pageProblems }) => {
  await page.goto(`/accounts/payments/${crypto.randomUUID()}`);
  await expect(main(page).getByRole('link', { name: /back|all/i })).toHaveAttribute('href', '/accounts/payments');
  await expect(trail(page).getByRole('link')).toHaveAttribute('href', '/accounts/payments');
  await page.waitForLoadState('networkidle');
  expect(pageProblems.splice(0).filter((p) => !/404/.test(p))).toEqual([]);
});

test('moving by the trail: the skip link still works, and the title is not under the bar', async ({ page, browserName }) => {
  for (const { list, url } of records.filter((x) => ['/sales/invoices', '/purchases/bills', '/admin/parties', '/hr/employees', '/stock/counts', '/crm/leads', '/accounts/journal'].includes(x.list))) await test.step(url, async () => {
    await page.goto(url);
    const from = await h1(page).textContent();
    await trail(page).getByRole('link').press('Enter');
    await page.waitForURL((x) => x.pathname === list);
    await expect(h1(page)).not.toHaveText(from!);
    const at = await page.evaluate(() => { const e = document.activeElement; return e === null || e === document.body ? 'BODY' : `${e.tagName} ${e.isConnected} ${(e.textContent ?? '').slice(0, 30)}`; });
    console.log('FOCUS', browserName, url.replace(/[0-9a-f-]{36}/, 'ID'), at);
    const skip = page.getByRole('link', { name: 'Skip to content' }).or(page.locator('.skip-link')).first();
    await skip.focus();
    await expect(skip).toBeInViewport({ ratio: 1 });
    await skip.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
    const title = await box(h1(page)), bar = await box(page.locator('.shell-header'));
    expect(title.y, `${list}: under the bar`).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
    await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
    expect(await page.evaluate(() => document.querySelector('#main')!.contains(document.activeElement)), `${list}: Tab goes on inside the page`).toBe(true);
    // The page before, then forward: the trail follows.
    // The skip link's #main is a step of its own in the history.
    await page.goBack();
    await page.goBack();
    await expect(h1(page)).toHaveText(from!);
    await expect(trail(page).getByRole('link')).toHaveAttribute('href', list);
  });
});

test('Quick bill tiles keep their height, with and without a picture', async ({ page }) => {
  const files = `http://127.0.0.1:${process.env['E2E_S3_PORT'] ?? 8333}`;
  await page.route(`${files}/**`, (r) => r.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64') }));
  await page.route(/\/api\/items(\?|\/find|$)/, async (r) => {
    const res = await r.fetch(); const body = await res.json() as { items?: { sku: string; pictures: unknown[] }[] };
    for (const i of body.items ?? []) if (i.sku === item('quick').sku) i.pictures = [{ fileId: crypto.randomUUID(), url: `${files}/radcore-files/p.png` }];
    await r.fulfill({ response: res, json: body });
  });
  await page.goto('/sales/quick-bill');
  for (const width of [1366, 768, 360, 320]) {
    await page.setViewportSize({ width, height: 740 });
    for (const k of ['plain', 'quick'] as const) {
      const tile = page.locator('.quick-tile').filter({ hasText: item(k).sku });
      await expect(tile).toBeVisible();
      const top = tile.locator('img, .admin-card-blank');
      const t = await box(tile), b = await box(top);
      const inner = t.width - 2 * (await tile.evaluate((e) => parseFloat(getComputedStyle(e).paddingInlineStart) + parseFloat(getComputedStyle(e).borderInlineStartWidth)));
      console.log('TILE', width, k, await top.evaluate((e) => e.tagName), Math.round(t.width), Math.round(t.height), Math.round(b.width), Math.round(b.height));
      expect(Math.abs(b.height - Math.min(inner * 2 / 3, 128)), `${k} at ${width}: picture area ${b.width}x${b.height}`).toBeLessThanOrEqual(1.5);
      // The blank area is drawn in the page's own colour, so only a picture has a width anyone sees.
      if (k === 'quick') expect(Math.abs(b.width - inner), `${k} at ${width}: fills the tile`).toBeLessThanOrEqual(1.5);
      const uncapped = await tile.evaluate((e) => { const x = e.querySelector<HTMLElement>('img, .admin-card-blank')!; x.style.maxBlockSize = 'none'; const h = e.getBoundingClientRect().height; x.style.maxBlockSize = ''; return h; });
      console.log('UNCAPPED', width, k, Math.round(uncapped));
    }
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    await page.locator('.quick-tiles').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/tiles-${test.info().project.name}-${width}.png`, caret: 'initial' });
  }
  await expectAccessible(page);
});

test('list headers: title left, main button right, one grey line under, at each width', async ({ page }) => {
  for (const list of LISTS) {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(list);
    await expect(h1(page)).toBeVisible();
    const head = main(page).locator('.page-head'), intro = main(page).locator('.page-intro');
    await expect(head, list).toHaveCount(1);
    await expect(intro, list).toHaveCount(1);
    await expect(h1(page), list).toHaveCSS('font-size', '24px');
    const t = await box(h1(page)), i = await box(intro), hb = await box(head), m = await box(trail(page));
    expect(Math.abs(t.x - m.x), `${list}: the title and the trail share a left edge`).toBeLessThanOrEqual(1);
    expect(i.y, `${list}: the line is under the header, not on it`).toBeGreaterThanOrEqual(hb.y + hb.height - 1);
    expect(i.y - hb.y - hb.height, `${list}: and close`).toBeLessThanOrEqual(12);
    const action = head.locator('.page-head-actions > *').first();
    if (await action.count() > 0) {
      const a = await box(action);
      expect(Math.abs(a.y + a.height / 2 - t.y - t.height / 2), `${list}: button beside the title`).toBeLessThanOrEqual(6);
      expect(Math.abs(hb.x + hb.width - (await box(head.locator('.page-head-actions'))).x - (await box(head.locator('.page-head-actions'))).width), `${list}: at the right`).toBeLessThanOrEqual(1);
    } else console.log('NOACTION', list);
    await expectAccessible(page);
    await narrow(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await expect(h1(page), list).toHaveCSS('font-size', '20px');
    if (list === '/sales/invoices' || list === '/purchases/bills') await page.screenshot({ path: `${SHOTS}/${test.info().project.name}${list.replaceAll('/', '-')}-320.png`, caret: 'initial' });
  }
});

for (const area of areas) test(`menu pages of ${area}: one title, inside the frame, no sideways scroll, readable light and dark`, async ({ page, browser, baseURL }) => {
  const mine = (await call<{ permissions: string[] }>(page.request, 'get', '/me')).permissions;
  const pages = NAV.find((n) => n.label === area)!.pages.filter((p, i, all) => all.findIndex((q) => q.href === p.href) === i);
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL });
  const theirs = (await call<{ permissions: string[] }>(owner.request, 'get', '/me')).permissions;
  const odd: string[] = [], none: string[] = [];
  try {
    for (const p of pages) await test.step(p.href, async () => {
      const own = allowed(p, mine);
      if (!own && !allowed(p, theirs)) { none.push(p.href); return; }
      const pg = own ? page : await owner.newPage();
      await pg.setViewportSize({ width: 1920, height: 1000 });
      await pg.goto(p.href);
      await expect(h1(pg), p.href).toBeVisible();
      await pg.waitForLoadState('networkidle');
      if (await pg.locator('h1').count() !== 1) odd.push(`${p.href} has ${await pg.locator('h1').count()} h1`);
      const m = await box(main(pg));
      if (m.width > 1345) odd.push(`${p.href} wide ${m.width}`);
      const client = await pg.evaluate(() => document.documentElement.clientWidth);
      if (Math.abs(m.x - (client - m.x - m.width)) > 2) odd.push(`${p.href} not centred ${m.x}`);
      for (const width of [1920, 1366, 768, 320]) {
        await pg.setViewportSize({ width, height: 800 });
        const over = await sideways(pg);
        if (over > 0) odd.push(`${p.href} sideways ${over} at ${width}`);
        if (width !== 768 && browser.browserType().name() === 'chromium') await pg.screenshot({ path: `${SHOTS}/page${p.href.replaceAll('/', '-')}-${width}.png`, caret: 'initial' });
      }
      await expectAccessible(pg);
      await pg.emulateMedia({ colorScheme: 'dark' });
      await expectAccessible(pg);
      await pg.emulateMedia({ colorScheme: 'light' });
      if (!own) await pg.close();
    });
  } finally { await owner.close(); }
  console.log('PAGES', area, pages.length, 'not open to admin or owner:', JSON.stringify(none), JSON.stringify(odd));
  expect(odd).toEqual([]);
});

// Run on #823 and on dev, to compare. It asserts nothing.
test('PROBE the role page and a product tile at 320 px', async ({ page }) => {
  const wide = () => page.evaluate(() => ({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    who: [...document.querySelectorAll<HTMLElement>('body *')].filter((e) => e.getBoundingClientRect().right > 321).slice(0, 12).map((e) => `${e.tagName}.${e.className} ${Math.round(e.getBoundingClientRect().left)}-${Math.round(e.getBoundingClientRect().right)} ${(e.textContent ?? '').slice(0, 60)}`) }));
  const who = test.info().project.name;
  for (const role of ['admin', 'stores', 'owner']) {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`/admin/roles/${role}`);
    await expect(page.locator('fieldset, h1').last()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.setViewportSize({ width: 320, height: 640 });
    await page.waitForTimeout(1500);
    console.log('PROBE', who, role, 'narrowed', JSON.stringify(await wide()));
    await page.reload();
    await page.waitForLoadState('networkidle');
    console.log('PROBE', who, role, 'opened at 320', JSON.stringify(await wide()));
    await page.evaluate(() => window.scrollTo(2000, 0));
    console.log('PROBE', who, role, 'scrolls to', await page.evaluate(() => window.scrollX));
    await page.screenshot({ path: `${SHOTS}/role-${role}-${who}-320.png`, caret: 'initial' });
  }
  await page.goto('/sales/quick-bill');
  const tile = page.locator('.quick-tile').first();
  await expect(tile).toBeVisible();
  console.log('PROBE', who, 'tile', JSON.stringify(await tile.evaluate((e) => [e.getBoundingClientRect(), e.firstElementChild!.getBoundingClientRect()].map((r) => `${Math.round(r.width)}x${Math.round(r.height)}`))));
});
