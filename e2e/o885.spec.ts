// NOT COMMITTED to dev: PR 885 (RAD-277). A picked document's lines come in once, for the right document, however slowly it is read.
import type { APIRequestContext, Page, Route } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { approve, batchId, behind, ids, item, seed, u } from './o250.ts';
import { btn, call, enc, main, today } from './o3.ts';
import { stateFor } from './people.ts';

test.describe.configure({ timeout: 300_000 });
test.use({ storageState: stateFor('admin') });

type Doc = { id: string; number: string };
/** A has two lines (plain and moved), B one (race): whichever came in can be told by its item. */
const docs: Record<string, { a: Doc; b: Doc }> = {};
let worker = '';
const A = () => [item('plain').sku, item('moved').sku], B = () => [item('race').sku];
const read = <T>(r: APIRequestContext, path: string, id: string) => call<T>(r, 'get', `${path}/${id}?input=${enc({ id })}`);

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  await seed(browser, baseURL!);
  await behind(browser, baseURL!, async (r, o) => {
    const plain = item('plain').id, moved = item('moved').id, race = item('race').id;
    const batch: Record<string, string> = { [plain]: await batchId(plain, 'B1'), [moved]: await batchId(moved, 'B2'), [race]: await batchId(race, 'B2') };
    const order = async (list: string[]): Promise<Doc> => {
      const { id } = await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: ids.buyer, businessDate: today, notes: null, lines: list.map((itemId) => ({ itemId, qty: '1', rate: '100.00', discountPercent: '0' })) });
      await call(r, 'post', `/sales/orders/${id}/confirm`, { id });
      return { id, number: (await read<{ number: string }>(r, '/sales/orders', id)).number };
    };
    docs['order'] = { a: await order([plain, moved]), b: await order([race]) };
    const sale = async (list: string[]) => call<{ invoice: Doc; delivery: { id: string } }>(r, 'post', '/sales/quick-bills', { partyId: ids.buyer, businessDate: today, locationId: ids.store, notes: null,
      lines: list.map((itemId) => ({ itemId, qty: '1', rate: '100.00', discountPercent: '0', batches: [{ batchId: batch[itemId], qty: '1' }], serials: [] })), payments: [] });
    const [s1, s2] = [await sale([plain, moved]), await sale([race])];
    docs['invoice'] = { a: s1.invoice, b: s2.invoice };
    const dn = async (id: string): Promise<Doc> => ({ id, number: (await read<{ number: string }>(r, '/sales/deliveries', id)).number });
    docs['delivery'] = { a: await dn(s1.delivery.id), b: await dn(s2.delivery.id) };
    const po = async (list: string[]): Promise<Doc> => {
      const { id } = await call<{ id: string }>(r, 'post', '/purchasing/orders', { supplierId: ids.supplier, businessDate: today, expectedBy: null, notes: null, texts: [], lines: list.map((itemId) => ({ itemId, qty: '2', rate: '30.00' })) });
      const { status } = await call<{ status: string }>(r, 'post', `/purchasing/orders/${id}/place`, { id });
      if (status === 'pending_approval') await approve(o, 'purchase-order', id);
      return { id, number: (await read<{ number: string }>(r, '/purchasing/orders', id)).number };
    };
    docs['po'] = { a: await po([plain, moved]), b: await po([race]) };
    worker = `OB job worker ${u}`;
    const partyId = (await call<{ id: string }>(r, 'post', '/parties', { name: worker, kinds: ['supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: '9876501234', email: null,
      addressLine1: '9 Works Lane', addressLine2: null, city: 'Pune', pincode: '411026' })).id;
    await call(r, 'post', '/stock/locations', { code: `OBJ-${u}`, name: `OB at the works ${u}`, kind: 'job_work', partyId });
    const none = { qty: '0', batches: [], serials: [] };
    const jobWork = async (list: string[]): Promise<Doc> => {
      const ch = await call<Doc>(r, 'post', '/stock/job-work/challans', { fromId: ids.store, partyId, businessDate: today, notes: null, lines: list.map(() => ({ itemId: plain, qty: '1', batches: [{ batchId: batch[plain], qty: '1' }], serials: [] })) });
      const { lines } = await read<{ lines: { id: string }[] }>(r, '/stock/job-work/challans', ch.id);
      return call<Doc>(r, 'post', '/stock/job-work/receipts', { challanId: ch.id, locationId: ids.store, businessDate: today, notes: null,
        lines: list.map((itemId, i) => ({ challanLineId: lines[i]!.id, made: { itemId, qty: '1', chargeRate: '15.00', serials: [] }, used: { qty: '1', batches: [{ batchId: batch[plain], qty: '1' }], serials: [] }, back: none, lost: none })) });
    };
    docs['jobWork'] = { a: await jobWork([moved, item('two').id]), b: await jobWork([race]) };
  });
});

const choose = (name: string) => async (page: Page, d: Doc) => {
  const box = page.getByRole('combobox', { name, exact: true });
  await box.click();
  await box.fill(d.number);
  await page.getByRole('option', { name: new RegExp(d.number.replace(/[/]/g, '\\/')) }).first().click();
};
const supplier = (name: () => string) => async (page: Page) => {
  const box = page.getByRole('combobox', { name: 'Supplier', exact: true });
  await box.click();
  await box.fill(name());
  await page.getByRole('option', { name: new RegExp(name()) }).first().click();
};
type Form = { url: string; key: string; path: string; add: string; first: string; pick: (page: Page, d: Doc) => Promise<void>; before?: (page: Page) => Promise<void>; a?: () => string[] };
const FORMS: Record<string, Form> = {
  'bill from an order': { url: '/purchases/bills/new', key: 'po', path: '/purchasing/orders', add: 'Add its lines', first: 'Add the lines of a purchase order', before: supplier(() => `OB supplier ${u}`), pick: choose('Add the lines of a purchase order') },
  'bill from job work': { url: '/purchases/bills/new', key: 'jobWork', path: '/stock/job-work/receipts', add: 'Add its charges', first: 'Add a job worker’s charges', before: supplier(() => worker),
    pick: async (page, d) => { await page.getByLabel('Add a job worker’s charges', { exact: true }).selectOption(d.id); }, a: () => [item('moved').sku, item('two').sku] },
  receipt: { url: '/purchases/receipts/new', key: 'po', path: '/purchasing/orders', add: 'Bring in its lines', first: 'Purchase order', pick: choose('Purchase order') },
  delivery: { url: '/sales/deliveries/new', key: 'order', path: '/sales/orders', add: 'Add its lines', first: 'Order', pick: choose('Order') },
  'delivery return': { url: '/sales/delivery-returns/new', key: 'delivery', path: '/sales/deliveries', add: 'Add its lines', first: 'Delivery', pick: choose('Delivery') },
  'credit note': { url: '/sales/credit-notes/new', key: 'invoice', path: '/sales/invoices', add: 'Add its lines', first: 'Invoice', pick: choose('Invoice') },
};

const lines = async (page: Page, skus: string[]) => (await Promise.all(skus.map((s) => page.locator('legend').filter({ hasText: s }).count()))).join();
const seldom = 'Choose from “';
/** Holds, or cuts, the read of one document until told otherwise. */
async function slow(page: Page, f: Form, d: Doc) {
  let open = false, cut = false, seen = 0, let_go = () => {};
  const held = new Promise<void>((done) => { let_go = done; });
  const is = (x: URL) => x.pathname === `/api${f.path}/${d.id}`;
  await page.route(is, async (route: Route) => { seen += 1; if (cut) return route.abort('aborted'); if (!open) await held; return route.continue(); });
  return { release: () => { open = true; let_go(); }, cut: (on: boolean) => { cut = on; if (on) open = true; }, seen: () => seen };
}
/** Nothing more comes in after the lines have. */
const settled = async (page: Page, skus: string[], want: string) => { await expect.poll(() => lines(page, skus)).toBe(want); await page.waitForTimeout(700); expect(await lines(page, skus)).toBe(want); };

for (const [name, f] of Object.entries(FORMS)) test(name, async ({ page, browserName }) => {
  const { a, b } = docs[f.key]!, aLines = (f.a ?? A)(), bLines = B(), all = [...aLines, ...bLines];
  const add = btn(page, f.add), loading = page.getByRole('status').filter({ hasText: 'Loading' }), first = page.getByText(`${seldom}${f.first}” first.`);
  const failures: string[] = [];
  page.on('dialog', (d) => { void d.accept(); });
  const part = async (what: string, work: () => Promise<void>) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.goto(f.url);
    if (f.before !== undefined) await f.before(page);
    await expect(add).toBeVisible();
    try { await work(); console.log('OK', name, what); } catch (e) { failures.push(`${what}: ${String(e).slice(0, 400)}`); console.log('RED', name, what, String(e).slice(0, 600)); await page.screenshot({ path: `e2e/shots/885-${browserName}-${name.replace(/ /g, '-')}-${failures.length}.png`, fullPage: true }).catch(() => undefined); }
  };

  await part('1 nothing picked: it says what to pick, and that goes once something is', async () => {
    await add.click();
    await expect(first).toBeVisible();
    await f.pick(page, a);
    await expect(first).toHaveCount(0);
    await add.click();
    await settled(page, all, '1,1,0');
  });
  await part('2 pressed once while it loads', async () => {
    const s = await slow(page, f, a);
    await f.pick(page, a);
    await expect.poll(s.seen).toBeGreaterThan(0);
    await add.click();
    await expect(loading).toBeVisible();
    await expect(page.getByText(seldom)).toHaveCount(0);
    expect(await lines(page, all)).toBe('0,0,0');
    if (browserName === 'chromium') { await page.setViewportSize({ width: 320, height: 640 }); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0); await expectAccessible(page); await page.setViewportSize({ width: 1280, height: 720 }); }
    s.release();
    await settled(page, all, '1,1,0');
    await expect(loading).toHaveCount(0);
  });
  await part('3 pressed twice while it loads', async () => {
    const s = await slow(page, f, a);
    await f.pick(page, a);
    await expect.poll(s.seen).toBeGreaterThan(0);
    await add.dblclick();
    await add.click();
    s.release();
    await settled(page, all, '1,1,0');
  });
  await part('4 another picked before the answer: the first never comes in, the second does on its own press', async () => {
    const [x, y] = [await slow(page, f, a), await slow(page, f, b)];
    await f.pick(page, a);
    await expect.poll(x.seen).toBeGreaterThan(0);
    await add.click();
    await expect(loading).toBeVisible();
    await f.pick(page, b);
    await expect.poll(y.seen).toBeGreaterThan(0);
    x.release();
    await page.waitForTimeout(700);
    expect(await lines(page, all)).toBe('0,0,0');
    y.release();
    await page.waitForTimeout(700);
    expect(await lines(page, all)).toBe('0,0,0');
    await add.click();
    await settled(page, all, '0,0,1');
  });
  await part('5 pressed for the first, then for the second: only the second comes in', async () => {
    const [x, y] = [await slow(page, f, a), await slow(page, f, b)];
    await f.pick(page, a);
    await add.click();
    await f.pick(page, b);
    await add.click();
    y.release(); x.release();
    await settled(page, all, '0,0,1');
  });
  await part('6 pressed, then the read fails: said, nothing comes in; Try again alone brings it once', async () => {
    const s = await slow(page, f, a);
    s.cut(true);
    await f.pick(page, a);
    await add.click();
    const said = page.getByRole('alert').filter({ hasText: 'It could not be read. Check the connection, then try again.' });
    await expect(said).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(seldom)).toHaveCount(0);
    await add.click();
    await page.waitForTimeout(500);
    expect(await lines(page, all)).toBe('0,0,0');
    await expect(said).toBeVisible();
    await expectAccessible(page);
    if (name === 'receipt') { await page.setViewportSize({ width: 320, height: 640 }); await main(page).screenshot({ path: `e2e/shots/885-${browserName}-failed-320.png` }); await page.setViewportSize({ width: 1280, height: 720 }); }
    s.cut(false);
    await btn(page, 'Try again').click();
    await expect(said).toHaveCount(0);
    console.log('AFTER TRY AGAIN', name, await lines(page, all), 'focus on', await page.evaluate(() => (document.activeElement === document.body ? 'BODY' : (document.activeElement?.textContent ?? '').slice(0, 40))));
    await settled(page, all, '1,1,0');
    console.log('FOCUS AFTER THE LINES', name, await page.evaluate(() => (document.activeElement === document.body ? 'BODY' : `${document.activeElement?.tagName} ${(document.activeElement?.textContent ?? '').slice(0, 40)}`)));
  });
  await part('6b fails twice, then another is picked: only the other comes in', async () => {
    const s = await slow(page, f, a);
    s.cut(true);
    await f.pick(page, a);
    await add.click();
    const said = page.getByRole('alert').filter({ hasText: 'It could not be read.' });
    await expect(said).toBeVisible({ timeout: 30_000 });
    const before = s.seen();
    await btn(page, 'Try again').click();
    await expect.poll(s.seen).toBeGreaterThan(before);
    await expect(said).toBeVisible({ timeout: 30_000 });
    expect(await lines(page, all)).toBe('0,0,0');
    s.cut(false);
    await f.pick(page, b);
    await expect(said).toHaveCount(0);
    await page.waitForTimeout(700);
    expect(await lines(page, all)).toBe('0,0,0');
    await add.click();
    await settled(page, all, '0,0,1');
  });
  if (name === 'receipt') await part('7 opened from its order, and pressed while it loads', async () => {
    const s = await slow(page, f, a);
    await page.goto(`${f.url}?orderId=${a.id}`);
    await expect.poll(s.seen).toBeGreaterThan(0);
    await add.click();
    s.release();
    await settled(page, all, '1,1,0');
  });
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  // Not saved on purpose: leaving asks, and nothing is lost that matters.
  expect(failures).toEqual([]);
});
