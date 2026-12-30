// Scratch branch only: PR 817 (RAD-269, items 5 to 10 through the screens; 11's guard against real failures).
import { createServer } from 'node:http';
import { randomInt, randomUUID } from 'node:crypto';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, call, enc, focused, main, today } from './scratch-helpers.ts';
import { batchId, behind, BUYER, ids, item, sell, seed, u } from './scratch-seed.ts';
import { seedReadyFile, stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });
test.describe.configure({ timeout: 180_000 });
type Doc = { partyId: string; kind: 'receipt' | 'payment'; table: string; id: string; due: string; url: string };
const LINES = 12;
let batch = '';

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  await seed(browser, baseURL!);
  batch = await batchId(item('plain').id, 'B1');
  await behind(browser, baseURL!, async (_, own) => { await call(own, 'put', '/purchasing/order-limits', { role: 'admin', maxTotal: '1000000.00', reason: 'E2E: may place' }); });
});

const invoice = async (r: APIRequestContext): Promise<Doc> => {
  const { invoice: i } = await sell(r, item('plain').id, ids.store, batch, '1');
  return { partyId: ids.buyer, kind: 'receipt', table: 'invoices', id: i.id, due: '105.00', url: `/sales/invoices/${i.id}` };
};
/** An order for `n` lines of 1 at 100.00, all received; what a bill's lines need. */
async function received(r: APIRequestContext, n: number) {
  const order = await call<{ id: string }>(r, 'post', '/purchasing/orders', { supplierId: ids.supplier, businessDate: today, expectedBy: null, notes: null,
    lines: Array.from({ length: n }, () => ({ itemId: item('bought').id, qty: '1.000', rate: '100.00' })) });
  expect((await call<{ approvalId: string | null }>(r, 'post', `/purchasing/orders/${order.id}/place`, {})).approvalId).toBeNull();
  const po = await call<{ number: string; lines: { id: string }[] }>(r, 'get', `/purchasing/orders/${order.id}`);
  const receipt = await call<{ id: string }>(r, 'post', '/purchasing/receipts', { orderId: order.id, businessDate: today, locationId: ids.store, rejectsLocationId: ids.rejects,
    supplierRef: null, notes: null, lines: po.lines.map((l) => ({ orderLineId: l.id, received: '1.000' })) });
  const got = await call<{ lines: { id: string }[] }>(r, 'get', `/purchasing/receipts/${receipt.id}`);
  await call(r, 'post', `/purchasing/receipts/${receipt.id}/post`, { lines: got.lines.map((l) => ({ lineId: l.id, batches: [{ batchNo: null, accepted: '1.000', rejected: '0.000' }], rejectReason: null, serials: [] })) });
  const { number } = await call<{ number: string }>(r, 'get', `/purchasing/receipts/${receipt.id}`);
  return { po: po.number, poLines: po.lines, receipt: receipt.id, receiptNumber: number, receiptLines: got.lines };
}
const bill = async (r: APIRequestContext): Promise<Doc> => {
  const g = await received(r, 1);
  const b = await call<{ id: string }>(r, 'post', '/purchasing/bills', { supplierId: ids.supplier, businessDate: today, supplierInvoiceNumber: `S/${randomInt(10_000_000)}`, supplierInvoiceDate: today,
    supplierGstin: null, statedTotal: '100.00', fileId: await seedReadyFile('purchase_bill'), notes: null,
    lines: [{ kind: 'goods', poLineId: g.poLines[0]!.id, receiptLineId: g.receiptLines[0]!.id, qty: '1.000', rate: '100.00' }] });
  await call(r, 'post', `/purchasing/bills/${b.id}/post`, {});
  return { partyId: ids.supplier, kind: 'payment', table: 'purchase_bills', id: b.id, due: '100.00', url: `/purchases/bills/${b.id}` };
};
const elsewhere = (browser: Browser, baseURL: string, d: Doc) => behind(browser, baseURL, async (r) => {
  const accounts = await call<{ items: { id: string; cash: boolean }[] }>(r, 'get', `/money-accounts?input=${enc({})}`);
  const { id } = await call<{ id: string }>(r, 'post', '/payments', { kind: d.kind, partyId: d.partyId, businessDate: today, amount: d.due, accountId: accounts.items.find((a) => !a.cash)!.id });
  await call(r, 'post', `/payments/${id}/allocations`, { id, businessDate: today, lines: [{ documentTable: d.table, documentId: d.id, amount: d.due }] });
});
const toast = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text });
const heading = (page: Page) => main(page).getByRole('heading', { level: 1 });
// What the press reads: the party's statement on an invoice; the bill and its supplier's open ones on a bill.
const READS = { invoice: /\/api\/parties\/[^/]+\/statement/, bill: /\/api\/purchasing\/bills(\/|\?|$)/ };
const STALE = 'These figures couldn’t be refreshed and may be out of date.';
/** Seen by a person: wholly on the screen, and nothing drawn over its middle. */
async function seen(page: Page, text: string) {
  await expect(toast(page, text)).toBeInViewport({ ratio: 1 });
  expect(await toast(page, text).evaluate((el) => {
    const b = el.getBoundingClientRect(), top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    return getComputedStyle(el).pointerEvents === 'none' || el.contains(top) || top?.tagName;
  })).toBe(true);
}
/** Only reads cut by the test. */
const cut = (problems: string[]) => { expect(problems.filter((p) => !/^request failed: GET .*\/(statement|purchasing\/bills|purchasing\/receipts|sales\/invoices)\b/.test(p))).toEqual([]); problems.splice(0); };

for (const [name, make] of [['invoice', invoice], ['bill', bill]] as const) {
  for (const [w, h] of [[1280, 400], [320, 640]] as const) {
    test(`5: ${name}, ${w} px: "Nothing is owed" is seen without scrolling`, async ({ page, browser, baseURL }) => {
      const d = await behind(browser, baseURL!, make);
      await page.setViewportSize({ width: w, height: h });
      await page.goto(d.url);
      const pay = btn(page, 'Register payment');
      await expect(pay).toBeVisible();
      await elsewhere(browser, baseURL!, d);
      await pay.scrollIntoViewIfNeeded();
      await pay.click();
      await seen(page, 'Nothing is owed');
      await expect(pay).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(main(page).getByText('Nothing is owed')).toHaveCount(0);
      await page.waitForTimeout(500);
      console.log(`OWED ${name} ${w} focus=${await focused(page)}`);
      await expectAccessible(page);
    });
  }

  const statement = READS[name];
  test(`6: ${name}: the heading takes the keyboard after a failed read and after Try again; a background failure neither scrolls nor takes the keyboard from a link`, async ({ page, browser, baseURL, pageProblems }) => {
    const d = await behind(browser, baseURL!, make);
    await page.goto(d.url);
    await expect(btn(page, 'Register payment')).toBeVisible();
    await page.route(statement, (route) => route.abort());
    await btn(page, 'Register payment').click();
    await expect(main(page).getByText(STALE)).toBeVisible({ timeout: 30_000 });
    await seen(page, STALE);
    await expect(heading(page)).toBeFocused();
    // Trying again while it still fails, then for good.
    await btn(page, 'Try again').click();
    await page.waitForTimeout(6_000);
    console.log(`AGAIN-FAILS ${name} focus=${await focused(page)}`);
    // That retry is over: a refresh in the background that works later clears the notice and leaves the reader alone.
    await page.setViewportSize({ width: 1280, height: 300 });
    await page.evaluate(() => { (document.activeElement as HTMLElement).blur(); window.scrollTo(0, 300); });
    const from = await page.evaluate(() => window.scrollY);
    expect(from).toBeGreaterThan(150);
    await page.unroute(statement);
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await expect(main(page).getByText(STALE)).toHaveCount(0, { timeout: 15_000 });
    await page.waitForTimeout(500);
    const to = await page.evaluate(() => window.scrollY);
    console.log(`HEALED ${name} scrollY ${from} -> ${to} focus=${await focused(page)}`);
    expect(await focused(page)).toBe('BODY');
    expect(to).toBeGreaterThan(from - 150); // no further than the notice's own height
    await page.setViewportSize({ width: 1280, height: 720 });
    // Once more, and this time Try again works.
    await page.route(statement, (route) => route.abort());
    await btn(page, 'Register payment').click();
    await expect(main(page).getByText(STALE)).toBeVisible({ timeout: 30_000 });
    await expect(heading(page)).toBeFocused();
    await page.unroute(statement);
    await btn(page, 'Try again').click();
    await expect(main(page).getByText(STALE)).toHaveCount(0);
    await expect(heading(page)).toBeFocused();
    cut(pageProblems);

    // In the background, reading further down with nothing focused, then with a link focused.
    const failBehind = async () => {
      await page.route(statement, (route) => route.abort());
      await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
      await expect(main(page).getByText(STALE)).toBeAttached({ timeout: 30_000 });
      await page.waitForTimeout(300);
    };
    await page.setViewportSize({ width: 1280, height: 300 });
    await page.evaluate(() => { (document.activeElement as HTMLElement).blur(); window.scrollTo(0, 250); });
    const at = await page.evaluate(() => window.scrollY);
    expect(at).toBeGreaterThan(100);
    // What the person is reading: whatever is drawn in the middle of the screen, and where it is afterwards.
    const reading = await page.evaluateHandle(() => document.elementFromPoint(640, 200)!);
    const y = () => reading.evaluate((e) => e.isConnected ? Math.round(e.getBoundingClientRect().top) : null);
    const before = await y(), tall = await page.evaluate(() => document.documentElement.scrollHeight);
    await failBehind();
    const now = await page.evaluate(() => window.scrollY), after = await y();
    console.log(`SCROLL ${name} scrollY ${at} -> ${now}, what is read ${before} -> ${after} (${await reading.evaluate((e) => e.tagName + ' ' + (e.textContent ?? '').slice(0, 40))}), page ${tall} -> ${await page.evaluate(() => document.documentElement.scrollHeight)} focus=${await focused(page)}`);
    // The browser may hold the reading place itself when something is added above; the heading must never be jumped to.
    expect(now).toBeGreaterThanOrEqual(at);
    await page.unroute(statement);
    await btn(page, 'Try again').click();
    await expect(main(page).getByText(STALE)).toHaveCount(0);
    const link = main(page).getByRole('link').last();
    await link.focus();
    const was = await focused(page);
    await failBehind();
    expect(await focused(page)).toBe(was);
    await page.unroute(statement);
    cut(pageProblems);
  });
}

for (const old of [false, true]) {
  test(`7: ${old ? 'control, with the old h1 put back' : 'the old-browser notice is never announced on a page change'}`, async ({ page }) => {
    const said: string[] = [];
    await page.exposeFunction('sayIt', (x: string) => { if (said.at(-1) !== x) said.push(x); });
    // What Next's own announcer says. It looks for an h1 while the page has no title, a moment between two pages: held open here.
    await page.addInitScript(() => {
      Object.defineProperty(document, 'title', { get: () => '', set: () => undefined });
      const attach = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (o) {
        const root = attach.call(this, o);
        if (this.localName === 'next-route-announcer') new MutationObserver(() => void (window as never as { sayIt: (x: string) => void }).sayIt(root.textContent ?? '')).observe(root, { childList: true, subtree: true, characterData: true });
        return root;
      };
    });
    await page.route(/_rsc=/, async (route) => { await new Promise((r) => setTimeout(r, 400)); await route.continue().catch(() => undefined); });
    await page.goto('/sales/invoices');
    await expect(heading(page)).toBeVisible();
    const putBack = () => page.evaluate(() => { if (document.querySelector('.browser-floor h1')) return; const h = document.createElement('h1'); h.textContent = 'Please update your browser'; document.querySelector('.browser-floor')!.prepend(h); });
    await page.waitForTimeout(1_000);
    if (old) await putBack();
    await page.waitForTimeout(300); said.length = 0;
    let loads = 0; page.on('domcontentloaded', () => { loads += 1; });
    const hrefs = await page.locator('a[href^="/"]').evaluateAll((as) => [...new Set(as.filter((a) => (a as HTMLElement).checkVisibility()).map((a) => a.getAttribute('href')!))].filter((h) => !h.includes('?') && h !== '/sales/invoices').slice(0, 8));
    expect(hrefs.length).toBeGreaterThan(3);
    for (const h of hrefs) {
      const a = page.locator(`a[href="${h}"]:visible`).first();
      if (await a.count() === 0) continue;
      const was = (await heading(page).textContent())!;
      await a.click();
      await page.waitForURL((x) => x.pathname === h);
      await expect(heading(page)).not.toHaveText(was);
      await expect(heading(page)).toBeVisible();
      await page.waitForTimeout(300);
      if (old) await putBack();
    }
    console.log(`SAID ${old ? 'control' : 'pr'} pages=${hrefs.join(' ')} full loads=${loads} ${JSON.stringify(said)}`);
    if (old) expect(said, 'the watch sees the old fault').toContain('Please update your browser');
    else {
      expect(said.filter((s) => /update your browser/i.test(s))).toEqual([]);
      // Whoever does see the notice sees the same: beside a real h1, same size and weight.
      const look = await page.evaluate(() => {
        const box = document.querySelector<HTMLElement>('.browser-floor')!; box.style.display = 'block';
        const h = document.createElement('h1'); h.textContent = 'Please update your browser'; box.append(h);
        const of = (e: Element) => { const s = getComputedStyle(e); return { size: s.fontSize, weight: s.fontWeight, family: s.fontFamily, margin: s.margin }; };
        const r = [of(box.querySelector('[role=heading]')!), of(h)]; h.remove(); box.style.display = ''; return r;
      });
      console.log(`LOOK ${JSON.stringify(look)}`);
      expect(look[0]!.size).toBe(look[1]!.size);
    }
  });
}

test('8: "Try again" on the last line of a long bill keeps the keyboard and the page at that line', async ({ page, browser, baseURL, pageProblems }) => {
  const g = await behind(browser, baseURL!, (r) => received(r, LINES));
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('/purchases/bills/new');
  const pick = async (box: ReturnType<Page['getByRole']>, text: string) => {
    await expect(box).toHaveAttribute('aria-expanded', 'false');
    await box.click();
    await box.fill(text);
    await page.locator('[cmdk-item]').filter({ hasText: text, hasNotText: 'Create' }).first().click();
  };
  await pick(page.getByRole('combobox', { name: 'Supplier', exact: true }), `OB supplier ${u}`);
  await pick(page.getByRole('combobox', { name: /^Add the lines of a purchase order$/ }), g.po);
  await btn(page, 'Add its lines').click();
  const line = page.getByRole('group', { name: new RegExp(`^Line ${LINES}: `) });
  const box = line.getByRole('combobox', { name: 'Goods receipt' });
  const one = new RegExp(`/api/purchasing/receipts/${g.receipt}($|\\?)`);
  await page.route(one, (route) => route.abort('aborted'));
  await pick(box, g.receiptNumber);
  const alert = line.getByText('That receipt could not be read.');
  await expect(alert).toBeVisible({ timeout: 30_000 });
  const top = await page.evaluate(() => window.scrollY);
  expect(top).toBeGreaterThan(300);
  await line.getByRole('button', { name: 'Try again' }).click();
  await expect(box).toBeFocused();
  await expect(box).toBeInViewport();
  await expect(alert).toBeVisible({ timeout: 30_000 });
  await expect(box).toBeFocused();
  await page.unroute(one);
  await line.getByRole('button', { name: 'Try again' }).click();
  await expect(alert).toHaveCount(0);
  await expect(line).toContainText('accepted on it');
  await expect(box).toBeFocused();
  await expect(box).toBeInViewport();
  console.log(`LONG ${top} -> ${await page.evaluate(() => window.scrollY)}`);
  cut(pageProblems);
});

test('9: the setting says what "Input credit from" covers', async ({ page }) => {
  await page.goto('/admin/settings');
  await expect(page.getByText('The suppliers whose GST on an expense is input credit; any other’s is part of the cost. Purchase bills from composition and unregistered suppliers carry no GST.')).toBeVisible();
  await expectAccessible(page);
});

test('10: a backwards range in the address is no dates; a right one still filters, and new dates replace it', async ({ page, browser, baseURL }) => {
  const d = await behind(browser, baseURL!, invoice);
  await behind(browser, baseURL!, (r) => call(r, 'get', `/money-accounts?input=${enc({})}`));
  await elsewhere(browser, baseURL!, d);
  const day = (n: number) => new Date(Date.parse(today) + n * 86_400_000).toISOString().slice(0, 10);
  for (const url of ['/sales/invoices', '/accounts/payments']) {
    const row = main(page).getByRole('row').filter({ hasText: BUYER });
    await page.goto(`${url}?from=${day(2)}&to=${day(1)}`);
    await expect(row.first()).toBeVisible();
    await expect(main(page).getByRole('alert')).toHaveCount(0);
    await page.goto(`${url}?from=${day(1)}&to=${day(2)}`);
    await expect(heading(page)).toBeVisible();
    await expect(row).toHaveCount(0);
    await page.goto(`${url}?from=${today}&to=${today}`);
    await expect(row.first()).toBeVisible();
    await page.goto(`${url}?from=${day(1)}`);
    await expect(heading(page)).toBeVisible();
    await expect(row).toHaveCount(0);
    // Still backwards by a day at the edge of a month, and nonsense.
    await page.goto(`${url}?from=2027-01-01&to=2026-12-31`);
    await expect(row.first()).toBeVisible();
    await page.goto(`${url}?from=x&to=${today}`);
    await expect(row.first()).toBeVisible();
  }
});

test('11: the guard still records requests that really fail', async ({ page, pageProblems }) => {
  // A server of the test's own: /drop cuts the connection, as a crashed API would; :1 has nobody listening.
  const server = createServer((q, s) => {
    if (q.url!.startsWith('/drop')) { q.socket.destroy(); return; }
    s.setHeader('content-type', 'text/html'); s.end('<!doctype html><title>t</title><link rel="icon" href="data:,"><p>ok</p>');
  });
  await new Promise<void>((r) => server.listen(3984, '127.0.0.1', r));
  try {
    await page.goto('http://127.0.0.1:3984/');
    const real = async (what: string, work: () => Promise<unknown>) => {
      await work();
      await expect.poll(() => pageProblems.filter((p) => p.startsWith('request failed:')).length, { message: what, timeout: 10_000 }).toBeGreaterThan(0);
      console.log(`REAL ${what}: ${pageProblems.splice(0).join(' | ')}`);
    };
    const id = randomUUID();
    await real('dropped GET', () => page.evaluate((x) => fetch(`/drop?${x}`).catch(() => 0), id));
    await real('dropped POST', () => page.evaluate(() => fetch('/drop', { method: 'POST', body: 'x' }).catch(() => 0)));
    await real('nobody listening', () => page.evaluate(() => fetch('http://127.0.0.1:59999/', { mode: 'no-cors' }).catch(() => 0)));
    await real('dropped image', () => page.evaluate(() => new Promise((r) => { const i = new Image(); i.onerror = r; i.src = '/drop.png'; })));
  } finally { server.closeAllConnections(); server.close(); }
});

test.fail('11: and a test in which one fails is failed by it', async ({ page }) => {
  const server = createServer((q, s) => { if (q.url === '/drop') q.socket.destroy(); else { s.setHeader('content-type', 'text/html'); s.end('<!doctype html><link rel="icon" href="data:,">'); } });
  await new Promise<void>((r) => server.listen(3984, '127.0.0.1', r));
  try {
    await page.goto('http://127.0.0.1:3984/');
    await page.evaluate(() => fetch('/drop').catch(() => 0));
    await page.waitForTimeout(500);
  } finally { server.closeAllConnections(); server.close(); }
});

for (const [url, reads, who] of [['/sales/invoices', /\/api\/sales\/invoices(\?|$)/, BUYER], ['/purchases/orders', /\/api\/purchasing\/orders(\?|$)/, `OB supplier ${u}`]] as const) {
  test(`shared re-read: "Try again" on ${url} after a failed load`, async ({ page, browser, baseURL, pageProblems }) => {
    await behind(browser, baseURL!, async (r) => { await invoice(r); await received(r, 1); });
    await page.route(reads, (route) => route.abort());
    await page.goto(url);
    const failed = main(page).getByText('The list could not be loaded.');
    await expect(failed).toBeVisible({ timeout: 30_000 });
    // It fails again: still said, still offered.
    await btn(page, 'Try again').click();
    await page.waitForTimeout(6_000);
    await expect(failed).toBeVisible();
    await page.unroute(reads);
    await btn(page, 'Try again').click();
    await expect(main(page).getByRole('row').filter({ hasText: who }).first()).toBeVisible();
    await expect(failed).toHaveCount(0);
    const at = await focused(page);
    console.log(`LIST ${url} focus=${at}`);
    expect(at).not.toBe('BODY');
    expect(pageProblems.filter((p) => !/^request failed: GET /.test(p) || !reads.test(p.split(' ')[3]!))).toEqual([]);
    pageProblems.splice(0);
  });
}
