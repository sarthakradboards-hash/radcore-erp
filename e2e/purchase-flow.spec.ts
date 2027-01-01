// The Purchase flow on one form (RAD-226; BRD flow 6.5): a request for quotation to a supplier made from the box, an order above the
// limit that waits for approval, goods received in two parts with chassis numbers and the quality check, bills in two parts (each
// form filled in with only what is left), a quantity typed past what came in refused, a price past the tolerance waiting for
// approval, a bill confirmed and paid. After each of the three steps a failed refresh must not bring its button back.
// The books check ends it (RAD-95).
import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext, Page, Browser } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import pg from 'pg';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { inMore, more, notOffered } from './more.ts';
import { stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.describe.configure({ mode: 'serial', timeout: 240_000 });
test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 6).toUpperCase();
// Made-up GSTINs, the plain supplier's and the new one's: only a registered supplier charges GST (RAD-267).
const first14 = `27AAAAA${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}A1Z`;
const GSTIN = `${first14}${gstinCheckChar(first14)}`;
const newFirst14 = first14.replace('AAAAA', 'BBBBB');
const NEW_GSTIN = `${newFirst14}${gstinCheckChar(newFirst14)}`;
const SUPPLIER = `Flow supplier ${u}`;
const ITEM = `Flow motor ${u}`;
const STORE = `Flow store ${u}`;
const REJECTS = `Flow rejects ${u}`;
const CHASSIS = [1, 2, 3].map((n) => `MA2${u}${n}`);
const SECTION = `Batch <b>1</b> ${u}`;
const NOTE = `Pack in foam & ship by road ${u}`;
const today = () => indiaDate(new Date());
const run = { po: '', receipt: '', receipt2: '', bill: '', second: '' };
/** What the API-made cases need: a plain item, the two places, a supplier. */
const made = { plain: '', store: '', rejects: '', supplier: '' };

async function api<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = await request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `post ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    const r = admin.request;
    await openYearFor(today());
    const hsn = `8501${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
    const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
    const rate = await r.put('/api/gst/rates', { data: { hsn, effectiveFrom: '2020-01-01', rate: '18', source: 'E2E notification', note: null, reason: 'E2E: GST rate' },
      headers: { 'idempotency-key': randomUUID(), origin } });
    expect(rate.status(), await rate.text()).toBe(200);
    const { id: categoryId } = await api<{ id: string }>(r, '/item-categories', { name: `Flow parts ${u}` });
    const plain = await api<{ id: string }>(r, '/items', { sku: `FP-${u}`, name: `Flow plain ${u}`, categoryId, hsn, unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: null });
    made.plain = plain.id;
    await api(r, '/items', { sku: `FM-${u}`, name: ITEM, categoryId, hsn, unit: 'NOS', barcode: null, serialised: true, hasChassis: true, purchasePrice: null });
    made.store = (await api<{ id: string }>(r, '/stock/locations', { code: `FS${u}`, name: STORE, kind: 'store' })).id;
    made.rejects = (await api<{ id: string }>(r, '/stock/locations', { code: `FR${u}`, name: REJECTS, kind: 'rejected' })).id;
    made.supplier = (await api<{ id: string }>(r, '/parties', { name: `Flow plain supplier ${u}`, kinds: ['supplier'], gstin: GSTIN, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
  } finally { await admin.close(); }
});

const dialog = (page: Page) => page.getByRole('dialog');
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const bar = (page: Page) => page.getByRole('list', { name: 'Where it is' }).getByRole('listitem');
const linked = (page: Page) => page.getByRole('navigation', { name: 'Related records' });
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const fact = (page: Page, term: string) => page.locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');
const line = (page: Page, n = 1) => page.getByRole('group', { name: new RegExp(`^(Line|Goods line) ${n}\\b`) });
/** The page at 320 px: nothing sideways, and axe clean. */
async function narrow(page: Page) {
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
  await page.setViewportSize(wide);
}

/** The card names narrower than their own longest word, so a word is split ("Ite/m"). */
const brokenNames = (page: Page) => page.evaluate(() => {
  const ink = document.createElement('canvas').getContext('2d')!;
  return [...document.querySelectorAll('.kit-table-stack [data-label]')].flatMap((cell) => {
    const name = getComputedStyle(cell, '::before'), width = parseFloat(name.width);
    if (Number.isNaN(width)) return []; // not a card at this width
    ink.font = `${name.fontWeight} ${name.fontSize} ${name.fontFamily}`;
    const word = Math.max(...cell.getAttribute('data-label')!.split(' ').map((w) => ink.measureText(w).width));
    return width < word - 1 ? [cell.getAttribute('data-label')!] : [];
  });
});

/** The words in number cells that run over two lines, so an amount is split in its digits. */
const brokenAmounts = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.kit-table-stack td.kit-numeric')].flatMap((cell) => {
  const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  const split: string[] = [];
  for (let node = texts.nextNode(); node !== null; node = texts.nextNode()) {
    for (const word of node.textContent!.matchAll(/\S+/g)) {
      const range = document.createRange();
      range.setStart(node, word.index);
      range.setEnd(node, word.index + word[0].length);
      if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) split.push(word[0]);
    }
  }
  return split;
}));

/** A document's line tables on a phone and on a tablet: each line is a card there, so nothing is swiped to (RAD-277). */
async function noSwipe(page: Page) {
  const wide = page.viewportSize()!;
  for (const width of [320, 360, 768, 1024]) {
    await page.setViewportSize({ width, height: 1024 });
    // Each one that swipes names itself: the table, its widths and the cells that stick out.
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.kit-table-stack .kit-table-scroll, html')]
      .filter((el) => el.scrollWidth > el.clientWidth)
      .map((el) => `${el.querySelector('caption')?.textContent ?? el.tagName}: ${el.scrollWidth} in ${el.clientWidth}; ${[...el.querySelectorAll('tbody > tr > *')]
        .filter((c) => c.scrollWidth > c.clientWidth || c.getBoundingClientRect().right > el.getBoundingClientRect().right)
        .map((c) => `${c.getAttribute('data-label')} "${c.textContent}" ${c.scrollWidth} in ${c.clientWidth}`).join(', ')}`)), `sideways at ${width}`).toEqual([]);
    if (width < 768) expect(await brokenNames(page), `names broken inside a word at ${width}`).toEqual([]);
    expect(await brokenAmounts(page), `amounts broken inside a word at ${width}`).toEqual([]);
  }
  await page.setViewportSize(wide);
}

const BUCKET = `http://127.0.0.1:${process.env['E2E_S3_PORT'] ?? 8333}/radcore-files`;
/** Answers the three calls of attaching the supplier's bill in the browser, with a ready file row (as flow 4 does). */
async function answerAttach(page: Page): Promise<void> {
  const id = randomUUID();
  const su = new pg.Client({ connectionString: process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e' });
  await su.connect();
  try {
    await su.query('begin');
    await su.query("set local app.principal = 'system:e2e-seed'");
    await su.query(`insert into radcore.files (id, kind, store_key, filename, content_type, size, status)
      values ($1, 'purchase_bill', $2, 'bill.pdf', 'application/pdf', 2048, 'ready')`, [id, `purchase_bill/${id}`]);
    await su.query('commit');
  } finally { await su.end(); }
  await page.route('**/api/files/purchase-bill', (route) => (route.request().method() === 'POST'
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id, url: BUCKET, fields: { key: `purchase_bill/${id}` } }) })
    : route.continue()));
  await page.route(BUCKET, (route) => route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } }));
  await page.route(`**/api/files/purchase-bill/${id}/confirm`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'checking' }) }));
}

let cuts = 0;
/** Makes the page's next reads of one record fail, as a dropped connection does; the answer undoes it. */
async function dropReads(page: Page, webPath: string, kind: 'orders' | 'receipts' | 'bills') {
  const url = `/api/purchasing/${kind}/${webPath.split('/').pop()}`;
  const handler = (route: import('@playwright/test').Route) => {
    if (route.request().method() !== 'GET') return route.continue();
    cuts += 1;
    return route.abort('aborted');
  };
  const matches = (u: URL) => u.pathname === url;
  await page.route(matches, handler);
  return async () => { await page.unroute(matches, handler); };
}
/** The failed reads made on purpose, and nothing else. */
const dropped = (pageProblems: string[]) => {
  expect(cuts).toBeGreaterThan(0);
  cuts = 0;
  expect(pageProblems.splice(0)).toEqual([]);
};

const heading1 = (page: Page) => page.locator('#main h1');

test('request for quotation to a new supplier, confirmed above the limit, approved by someone else', async ({ page, browser, baseURL, pageProblems }) => {
  await page.goto('/purchases/orders/new');
  const supplier = page.getByRole('combobox', { name: 'Supplier' });
  await supplier.fill(SUPPLIER);
  await page.getByRole('option', { name: `Create “${SUPPLIER}”` }).click();
  // A supplier's state decides the GST on its bills, so the box asks for it before it saves into Masters.
  const created = page.getByRole('dialog', { name: 'New party' });
  await expect(created.getByLabel('Name')).toHaveValue(SUPPLIER);
  await created.getByLabel('State', { exact: true }).selectOption('27');
  await created.getByLabel(/^GSTIN/).fill(NEW_GSTIN);
  await created.getByRole('button', { name: 'Save party' }).click();
  await expect(created).toHaveCount(0);
  await expect(supplier).toHaveValue(SUPPLIER);
  await line(page).getByRole('combobox', { name: 'Item' }).fill(ITEM);
  await page.getByRole('option', { name: ITEM }).first().click();
  await line(page).getByLabel('Quantity').fill('3');
  await line(page).getByLabel('Rate').fill('10000.00');
  // A section and a note after the line (RAD-228): they carry no amount, and the order's totals are the same with them.
  await btn(page, 'Add a section').click();
  await page.getByRole('textbox', { name: 'Section heading' }).fill(SECTION);
  await btn(page, 'Add a note').click();
  await page.getByRole('textbox', { name: 'Note', exact: true }).fill(NOTE);
  await btn(page, 'Save the draft').click();
  await expect(page).toHaveURL(/\/purchases\/orders\/[0-9a-f-]{36}$/);
  run.po = new URL(page.url()).pathname;
  const poRows = page.getByRole('table', { name: /^Lines/ }).getByRole('row');
  await expect(poRows.nth(2)).toContainText(SECTION);
  await expect(poRows.nth(3)).toContainText(NOTE);
  await expect(heading(page)).toHaveText('Draft purchase order');
  await expect(bar(page)).toHaveText(['Draft (now)', 'Placed', 'Closed']);
  await expect(page.getByRole('link', { name: 'Receive products' })).toHaveCount(0);
  await expectAccessible(page);
  // The step is taken, and the page's refresh after it fails: Confirm order stays away, the page says why, and focus is on the heading.
  const restore = await dropReads(page, run.po, 'orders');
  await btn(page, 'Confirm order').click();
  await dialog(page).getByRole('button', { name: 'Confirm order' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(btn(page, 'Confirm order')).toHaveCount(0);
  // Nothing a draft that has gone for approval no longer allows comes back, and the page says where it is.
  await expect(page.getByRole('link', { name: 'Edit', exact: true })).toHaveCount(0);
  await notOffered(page, 'Delete', 'Cancel the PO');
  await expect(page.getByText('This purchase order is at or above its placer’s limit and waits for someone else’s approval.')).toBeVisible();
  await expect(page.getByText(/couldn’t refresh after your last step/)).toBeVisible();
  await expect(heading1(page)).toBeFocused();
  await restore();
  await btn(page, 'Try again').click();
  await expect(page.getByText('This purchase order is at or above its placer’s limit and waits for someone else’s approval.')).toBeVisible();
  await expect(btn(page, 'Confirm order')).toHaveCount(0);
  dropped(pageProblems);
  await narrow(page);

  // Someone else approves: the owner.
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    const o = await owner.newPage();
    await o.goto('/purchases/approvals');
    // A draft has no number yet, so this journey's request is picked by the link to its order: others may be waiting too.
    await o.getByRole('row').filter({ has: o.locator(`a[href="${run.po}"]`) }).getByRole('button', { name: /^Review the purchase order/ }).click();
    await expect(o.getByText(SUPPLIER).first()).toBeVisible({ timeout: 15_000 });
    // 3 x 10,000.00 = 30,000.00 taxable, 18% GST: 35,400.00
    await expect(o.getByText('₹35,400.00').first()).toBeVisible();
    await btn(o, 'Approve and place').first().click();
    await dialog(o).getByRole('button', { name: 'Approve and place' }).click();
    await expect(dialog(o)).toHaveCount(0);
  } finally { await owner.close(); }

  await page.goto(run.po);
  await expect(heading(page)).toHaveText(/^Purchase order \S+/);
  await expect(bar(page)).toHaveText(['Draft (done)', 'Placed (now)', 'Closed']);
  await expect(fact(page, 'Supplier')).toHaveText(SUPPLIER);
  await expect(linked(page)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Receive products' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Create bill' })).toHaveCount(0);
  await noSwipe(page);
});

/** Receives what the form starts with against the order, as many as `units` chassis numbers, then validates it. Answers the receipt's path. */
async function receive(page: Page, browser: Browser, baseURL: string, o: { fills: string; units: string[]; first: boolean }, pageProblems?: string[]): Promise<string> {
  // A second person checks the goods (D-029): the stores person records the arrival, this person validates it.
  const stores = await browser.newContext({ storageState: stateFor('stores'), baseURL });
  const k = await stores.newPage();
  await k.goto(run.po);
  await k.getByRole('link', { name: 'Receive products' }).click();
  await expect(k).toHaveURL(/\/purchases\/receipts\/new\?orderId=/);
  // Only what is still to come is filled in.
  await expect(line(k).getByLabel('Received')).toHaveValue(o.fills);
  if (o.first) await line(k).getByLabel('Received').fill(String(o.units.length));
  await k.getByLabel('Accepted goods go to').selectOption({ label: STORE });
  await btn(k, 'Save the arrival').click();
  await expect(k).toHaveURL(/\/purchases\/receipts\/[0-9a-f-]{36}$/);
  const path = new URL(k.url()).pathname;
  await expect(bar(k)).toHaveText(['Waiting for QC (now)', 'Posted']);
  await expect(linked(k).getByRole('link', { name: /^Purchase order/ })).toBeVisible();
  await expectAccessible(k);
  await stores.close();

  // A draft arrival already holds these goods: the order offers only what no arrival holds, and nothing when that is none.
  await page.goto(run.po);
  await expect(page.getByRole('link', { name: 'Receive products' })).toHaveCount(Number(o.fills) > o.units.length ? 1 : 0);
  await page.goto(path);

  await page.getByRole('link', { name: 'Validate…' }).click();
  await expect(page).toHaveURL(/\/qc$/);
  for (const [n, chassis] of o.units.entries()) {
    await page.getByRole('button', { name: 'Add a unit' }).click();
    const unit = page.getByRole('group', { name: new RegExp(`^Unit ${n + 1}\\b`) });
    await unit.getByLabel('Serial number').fill(`S${chassis}`);
    await unit.getByLabel('Chassis number').fill(chassis);
  }
  await expectAccessible(page);
  await narrow(page);
  // The refresh after QC fails: the receipt is posted, but the page can't say so, and Validate doesn't come back.
  const restore = pageProblems === undefined ? undefined : await dropReads(page, path, 'receipts');
  await btn(page, 'Validate').click();
  await expect(page).toHaveURL(new RegExp(`${path}\\?validated=.+$`));
  if (restore !== undefined) {
    // The page says what the step did (posted, with its number) and offers nothing a posted receipt no longer allows.
    await expect(heading(page)).toHaveText(/^Goods receipt \S+/);
    await expect(bar(page)).toHaveText(['Waiting for QC (done)', 'Posted (now)']);
    for (const gone of ['Validate…', 'Change the arrival', 'Create bill']) await expect(page.getByRole('link', { name: gone, exact: true })).toHaveCount(0);
    await notOffered(page, 'Delete', 'Cancel', 'Cancel the receipt');
    await expect(page.getByText(/couldn’t refresh after your last step/)).toBeVisible();
    await restore();
    await btn(page, 'Try again').click();
    dropped(pageProblems!);
  }
  await expect(heading(page)).toHaveText(/^Goods receipt \S+/);
  // The read worked: the heading has focus on the new address, not the page body.
  if (restore === undefined) await expect(heading1(page)).toBeFocused();
  await expect(bar(page)).toHaveText(['Waiting for QC (done)', 'Posted (now)']);
  await expect(page.getByRole('link', { name: 'Create bill' })).toBeVisible();
  return path;
}

test('receive products in two parts, each form filled in with only what is left, with chassis numbers and the quality check', async ({ page, browser, baseURL, pageProblems }) => {
  // 3 are ordered: 2 come first (the form starts with 3 and is brought down), then the 1 left.
  run.receipt = await receive(page, browser, baseURL!, { fills: '3', units: CHASSIS.slice(0, 2), first: true }, pageProblems);
  await page.goto(run.po);
  await expect(bar(page)).toHaveText(['Draft (done)', 'Placed (now)', 'Closed']);
  await expect(linked(page).getByRole('link', { name: 'Receipts 1', exact: true })).toBeVisible();
  run.receipt2 = await receive(page, browser, baseURL!, { fills: '1', units: CHASSIS.slice(2), first: false });
  await page.goto(run.po);
  await expect(bar(page)).toHaveText(['Draft (done)', 'Placed (done)', 'Closed (now)']);
  await expect(linked(page).getByRole('link', { name: 'Receipts 2', exact: true })).toBeVisible();
  // Nothing is left to come.
  await expect(page.getByRole('link', { name: 'Receive products' })).toHaveCount(0);
});

/** Fills the part of the bill form the order doesn't know: the supplier's own number, date and total, and their paper. */
async function theirBill(page: Page, n: number | string, total: string, gstin = NEW_GSTIN) {
  await answerAttach(page);
  await page.getByLabel('Supplier’s invoice number').fill(`INV-${u}-${n}`);
  await page.getByLabel('Supplier’s invoice date').fill(today());
  await page.getByLabel('Supplier’s GSTIN').fill(gstin);
  await page.getByLabel('Total on the supplier’s bill').fill(total);
  await page.getByLabel('Supplier’s bill', { exact: true }).setInputFiles({ name: 'bill.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 e2e') });
  await expect(page.getByText('Their bill is attached. Choose another file to replace it.')).toBeVisible();
}

test('create bill from the first receipt: only its goods, confirmed, then the payment registered', async ({ page, pageProblems }) => {
  await page.goto(run.receipt);
  await page.getByRole('link', { name: 'Create bill' }).click();
  await expect(page).toHaveURL(/\/purchases\/bills\/new\?orderId=.*&receiptId=/);
  await expect(page.getByRole('combobox', { name: 'Supplier' })).toHaveValue(SUPPLIER);
  // The receipt's 2, not the order's 3: the other receipt's goods are not on this bill.
  await expect(page.getByRole('group', { name: /^Line \d+: / })).toHaveCount(1);
  await expect(line(page).getByLabel('Quantity')).toHaveValue('2');
  await expect(line(page).getByLabel(/^Billed rate/)).toHaveValue('10000.00');
  // The order's section and note follow its only line, with nothing under them, so this bill leaves them out; a note is added here (RAD-228).
  await expect(page.getByText('Left out: 1 section with nothing billed under it')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Section heading' })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Note', exact: true })).toHaveCount(0);
  await btn(page, 'Add a note').click();
  await page.getByRole('textbox', { name: 'Note', exact: true }).fill(NOTE);
  // 2 x 10,000.00 = 20,000.00, GST 18%: 23,600.00
  await theirBill(page, 1, '23600.00');
  // The server's working shows before anything is saved (RAD-277), and another GSTIN is said at once.
  await expect(page.getByRole('region', { name: 'Worked out from the lines' })).toContainText('₹23,600.00');
  await page.getByLabel('Supplier’s GSTIN').fill(GSTIN);
  await expect(page.getByText('This differs from the one on file')).toBeVisible();
  await page.getByLabel('Supplier’s GSTIN').fill(NEW_GSTIN);
  await expectAccessible(page);
  await narrow(page); // the form with its supplier picked fits 320 px
  await btn(page, 'Save the draft').click();
  await expect(page).toHaveURL(/\/purchases\/bills\/[0-9a-f-]{36}$/);
  run.bill = new URL(page.url()).pathname;
  await expect(bar(page)).toHaveText(['Draft (now)', 'Posted']);
  const match = page.getByRole('region', { name: 'Goods against their purchase orders and receipts' }).getByRole('row').nth(1);
  await expect(match).toContainText(ITEM);
  await expect(match).toContainText('Received');
  await expect(match).toContainText('Within tolerance');
  const texts = page.getByRole('table', { name: 'Sections and notes' });
  await expect(texts).toContainText(NOTE);
  await expect(texts).not.toContainText(SECTION);
  await expect(btn(page, 'Register payment')).toHaveCount(0);
  await narrow(page);
  await noSwipe(page);

  // Confirmed, and the refresh after it fails: Confirm doesn't come back and focus is on the heading.
  const restore = await dropReads(page, run.bill, 'bills');
  await btn(page, 'Confirm').click();
  await dialog(page).getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(btn(page, 'Confirm')).toHaveCount(0);
  // The page says it is posted, with its number, and offers no Edit, Delete or Cancel.
  await expect(heading(page)).toHaveText(/^Purchase bill \S+/);
  await expect(bar(page)).toHaveText(['Draft (done)', 'Posted (now)']);
  await expect(page.getByRole('link', { name: 'Edit', exact: true })).toHaveCount(0);
  await notOffered(page, 'Delete', 'Cancel', 'Cancel it');
  await expect(page.getByText(/couldn’t refresh after your last step/)).toBeVisible();
  await expect(heading1(page)).toBeFocused();
  await restore();
  // The payment's own notice has a retry too; this one is the page's.
  await page.getByRole('button', { name: 'Try again', exact: true }).first().click();
  dropped(pageProblems);
  await expect(heading(page)).toHaveText(/^Purchase bill \S+/);
  await expect(bar(page)).toHaveText(['Draft (done)', 'Posted (now)']);
  await expect(fact(page, 'Amount due')).toHaveText('₹23,600.00');
});

// The Owner: a supplier paid 23,600.00 by anyone else waits for the Owner's approval (D-050).
test.describe('paying the first bill', () => {
  test.use({ storageState: stateFor('owner') });

  test('the Owner registers the payment and the bill reads Paid', async ({ page }) => {
    await page.goto(run.bill);
    const pay = page.getByRole('dialog', { name: 'Register payment' });
    await btn(page, 'Register payment').click();
    await expect(pay.getByLabel('Amount')).toHaveValue('23600.00');
    const account = pay.getByLabel('Money account');
    const bank = (await account.locator('option', { hasText: /bank/i }).first().textContent())!;
    await account.selectOption({ label: bank });
    await expectAccessible(page);
    await pay.getByRole('button', { name: 'Register payment' }).click();
    await expect(pay).toHaveCount(0);
    await expect(heading1(page)).toBeFocused();
    await expect(fact(page, 'Amount due')).toHaveText('₹0.00');
    await expect(page.getByText('Paid', { exact: true }).first()).toBeVisible();
    await expect(btn(page, 'Register payment')).toHaveCount(0);
  });
});

test('the second bill starts with only what is left; a quantity typed too high is refused, a price past the tolerance waits for approval', async ({ page, pageProblems }) => {
  await page.goto(run.po);
  await expect(linked(page).getByRole('link', { name: 'Bills 1', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Create bill' }).click();
  // The first receipt's 2 are billed: only the second receipt's 1 is offered.
  await expect(page.getByRole('group', { name: /^Line \d+: / })).toHaveCount(1);
  await expect(line(page).getByLabel('Quantity')).toHaveValue('1');
  // The person types 3: past what is left to bill.
  await line(page).getByLabel('Quantity').fill('3');
  await theirBill(page, 2, '35400.00');
  await btn(page, 'Save the draft').click();
  await expect(page).toHaveURL(/\/purchases\/bills\/[0-9a-f-]{36}$/);
  run.second = new URL(page.url()).pathname;
  await btn(page, 'Confirm').click();
  await dialog(page).getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog(page)).toContainText('A line bills more than came in on its goods receipt.');
  // The refusal made on purpose, and nothing else.
  expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: POST .*\/post$/)]);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(bar(page)).toHaveText(['Draft (now)', 'Posted']);

  // The one left, at 12,500.00 against the order's 10,000.00: past the tolerance.
  await page.getByRole('link', { name: 'Edit' }).click();
  await line(page).getByLabel('Quantity').fill('1');
  await line(page).getByLabel(/^Billed rate/).fill('12500.00');
  await page.getByLabel('Total on the supplier’s bill').fill('14750.00');
  await btn(page, 'Save the draft').click();
  await expect(page).toHaveURL(new RegExp(`${run.second}$`));
  const match = page.getByRole('region', { name: 'Goods against their purchase orders and receipts' }).getByRole('row').nth(1);
  await expect(match).toContainText('Past tolerance');
  await btn(page, 'Confirm').click();
  await dialog(page).getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByText(/waiting for someone else’s approval/).first()).toBeVisible();
  await expect(btn(page, 'Confirm')).toHaveCount(0);
  await expectAccessible(page);

  // Everything received is billed or waiting on its own bill: a bill waiting for approval takes nothing off yet, so the order still
  // offers it; the bills it links to are both there.
  await page.goto(run.po);
  await linked(page).getByRole('link', { name: 'Bills 2', exact: true }).click();
  await expect(page).toHaveURL(/\/purchases\/bills\?orderId=/);
  await expect(page.getByRole('row').filter({ hasText: SUPPLIER })).toHaveCount(2);
});


/** An order of `qty` of the plain item, made and placed through the API (the owner approves what the admin's limit sends up). */
async function placedOrder(page: Page, browser: Browser, baseURL: string, qty: string): Promise<{ path: string; id: string; lineId: string }> {
  const { id } = await api<{ id: string }>(page.request, '/purchasing/orders', { supplierId: made.supplier, businessDate: today(), expectedBy: null, notes: null,
    lines: [{ itemId: made.plain, qty, rate: '10000.00' }] });
  const asked = await api<{ approvalId: string; versionHash: string }>(page.request, `/purchasing/orders/${id}/place`, {});
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL });
  try {
    await api(owner.request, `/approvals/purchase-order/${asked.approvalId}/decision`, { decision: 'approve', versionHash: asked.versionHash });
  } finally { await owner.close(); }
  const order = await (await page.request.get(`/api/purchasing/orders/${id}`)).json() as { lines: { id: string }[] };
  return { path: `/purchases/orders/${id}`, id, lineId: order.lines[0]!.id };
}
/** An arrival of `received` against the order's one line, inspected with `rejected` of them turned down: posted. */
async function arrived(page: Page, browser: Browser, baseURL: string, order: { id: string; lineId: string }, received: number, rejected: number, post = true): Promise<string> {
  const { id } = await api<{ id: string }>(page.request, '/purchasing/receipts', { orderId: order.id, businessDate: today(), locationId: made.store,
    rejectsLocationId: made.rejects, supplierRef: null, notes: null, lines: [{ orderLineId: order.lineId, received: `${received}.000` }] });
  const lineId = ((await (await page.request.get(`/api/purchasing/receipts/${id}`)).json()) as { lines: { id: string }[] }).lines[0]!.id;
  if (post) {
    // A second person checks the goods (D-029).
    const checker = await browser.newContext({ storageState: stateFor('stores'), baseURL });
    try {
      await api(checker.request, `/purchasing/receipts/${id}/post`, { lines: [{ lineId, batches: [{ batchNo: null, accepted: `${received - rejected}.000`, rejected: `${rejected}.000` }],
        rejectReason: rejected === 0 ? null : 'E2E: cracked', serials: [] }] });
    } finally { await checker.close(); }
  }
  return id;
}

test('bills start from what is left: 2 of 4 received and billed, then the other 2; 3 received with 1 rejected', async ({ page, browser, baseURL }) => {
  const four = await placedOrder(page, browser, baseURL!, '4.000');
  await arrived(page, browser, baseURL!, four, 2, 0);
  await page.goto(four.path);
  await inMore(page, 'Create bill'); // two are still to come
  await expect(line(page).getByLabel('Quantity')).toHaveValue('2');
  await theirBill(page, 'F1', '23600.00', GSTIN);
  await btn(page, 'Save the draft').click();
  await expect(page).toHaveURL(/\/purchases\/bills\/[0-9a-f-]{36}$/);
  await btn(page, 'Confirm').click();
  await dialog(page).getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(bar(page)).toHaveText(['Draft (done)', 'Posted (now)']);
  // The first 2 are billed, and the 2 that have not come are not offered: nothing is left to bill until they do.
  await page.goto(four.path);
  await expect(page.getByRole('link', { name: 'Create bill' })).toHaveCount(0);
  await arrived(page, browser, baseURL!, four, 2, 0);
  await page.goto(four.path);
  await page.getByRole('link', { name: 'Create bill' }).click();
  await expect(page.getByRole('group', { name: /^Line \d+: / })).toHaveCount(1);
  await expect(line(page).getByLabel('Quantity')).toHaveValue('2');

  // 3 come, 1 turned down at QC: the bill starts at the 2 that were accepted.
  const three = await placedOrder(page, browser, baseURL!, '3.000');
  await arrived(page, browser, baseURL!, three, 3, 1);
  await page.goto(three.path);
  await page.getByRole('link', { name: 'Create bill' }).click(); // nothing is left to receive, so it is the main button
  await expect(line(page).getByLabel('Quantity')).toHaveValue('2');
});

test('an order the approver turned down says so, with the reason, until it is sent again', async ({ page, browser, baseURL }) => {
  const { id } = await api<{ id: string }>(page.request, '/purchasing/orders', { supplierId: made.supplier, businessDate: today(), expectedBy: null, notes: null,
    lines: [{ itemId: made.plain, qty: '1.000', rate: '10000.00' }] });
  const asked = await api<{ approvalId: string }>(page.request, `/purchasing/orders/${id}/place`, {});
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    await api(owner.request, `/approvals/purchase-order/${asked.approvalId}/decision`, { decision: 'reject', reason: 'E2E: the price is past the quote' });
  } finally { await owner.close(); }
  await page.goto(`/purchases/orders/${id}`);
  await expect(heading(page)).toHaveText('Draft purchase order');
  await expect(page.getByText(/The approver turned this order down on .*: E2E: the price is past the quote/)).toBeVisible();
  await expectAccessible(page);
  await btn(page, 'Confirm order').click();
  await dialog(page).getByRole('button', { name: 'Confirm order' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByText('This purchase order is at or above its placer’s limit and waits for someone else’s approval.')).toBeVisible();
  await expect(page.getByText(/The approver turned this order down/)).toHaveCount(0);
});

test('a receipt trusts its address only when the refresh failed; a cancel whose refresh fails reads Cancelled and offers no step', async ({ page, browser, baseURL, pageProblems }) => {
  const order = await placedOrder(page, browser, baseURL!, '2.000');
  const draft = await arrived(page, browser, baseURL!, order, 1, 0, false);
  // An edited or shared address does not make a draft read Posted: the read is the truth.
  await page.goto(`/purchases/receipts/${draft}?validated=GRN-MADE-UP`);
  await expect(heading(page)).toHaveText('Goods receipt waiting for QC');
  await expect(bar(page)).toHaveText(['Waiting for QC (now)', 'Posted']);
  await expect(page.getByRole('link', { name: 'Validate…' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Change the arrival', exact: true })).toBeVisible();

  const posted = await arrived(page, browser, baseURL!, order, 1, 0);
  await page.goto(`/purchases/receipts/${posted}`);
  await expect(more(page)).toBeVisible();
  const restore = await dropReads(page, `/purchases/receipts/${posted}`, 'receipts');
  await inMore(page, 'Cancel the receipt');
  await dialog(page).getByLabel('Reason').fill('E2E: sent back');
  await dialog(page).getByRole('button', { name: 'Cancel the receipt' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(bar(page)).toHaveText(['Waiting for QC (done)', 'Posted (done)', 'Cancelled (now)']);
  await notOffered(page, 'Cancel the receipt');
  await expect(page.getByRole('link', { name: 'Create bill' })).toHaveCount(0);
  await expect(page.getByText(/couldn’t refresh after your last step/)).toBeVisible();
  await expect(heading1(page)).toBeFocused();
  await restore();
  await btn(page, 'Try again').click();
  dropped(pageProblems);
  await expect(bar(page)).toHaveText(['Waiting for QC (done)', 'Posted (done)', 'Cancelled (now)']);
});

test('a supplier with no purchase order to bill says so, and the bill form still fits 320 px', async ({ page }) => {
  const name = `Flow idle supplier ${u}`;
  await api(page.request, '/parties', { name, kinds: ['supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null,
    addressLine1: null, addressLine2: null, city: null, pincode: null });
  await page.goto('/purchases/bills/new');
  await page.getByRole('combobox', { name: 'Supplier' }).fill(name);
  await page.getByRole('option', { name, exact: true }).click();
  // A line of text, in full at 320 px (RAD-239), not a select's option cut off at its width.
  const none = page.getByText('This supplier has no purchase order to bill', { exact: true });
  await expect(none).toBeVisible();
  await expect(page.getByRole('combobox', { name: /purchase order/i })).toHaveCount(0);
  await narrow(page);
  await page.setViewportSize({ width: 320, height: 640 });
  const box = (await none.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  expect(await none.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('a press before the order has loaded brings its lines in once when it arrives; a failed read says so and is tried again', async ({ page, browser, baseURL }) => {
  const order = await placedOrder(page, browser, baseURL!, '2.000');
  const { number } = await (await page.request.get(`/api/purchasing/orders/${order.id}`)).json() as { number: string };
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let down = false;
  await page.route(new RegExp(`/api/purchasing/orders/${order.id}(\\?|$)`), async (route) => {
    if (down) return route.abort('aborted');
    await held;
    return route.continue();
  });
  const choose = async () => {
    await page.goto('/purchases/receipts/new');
    const box = page.getByRole('combobox', { name: 'Purchase order' });
    await box.click();
    await box.fill(number);
    await page.getByRole('option', { name: new RegExp(number) }).first().click();
  };

  await choose();
  await btn(page, 'Bring in its lines').click();
  await expect(page.getByRole('status').filter({ hasText: 'Loading…' })).toBeVisible();
  await expect(page.getByText(/Choose from “Purchase order” first/)).toHaveCount(0);
  release();
  await expect(page.getByText(`Against purchase order ${number} from`)).toBeVisible();
  await expect(page.getByLabel('Received', { exact: true })).toHaveValue('2');

  down = true;
  await choose();
  await expect(page.getByRole('alert').filter({ hasText: 'It could not be read.' })).toBeVisible();
  down = false;
  await btn(page, 'Try again').click();
  // Try again carries the lines in itself.
  await expect(page.getByText(`Against purchase order ${number} from`)).toBeVisible();

  // Opened from the order: its own preset and the remembered press bring one set of lines, not two.
  const again = new Promise<void>((resolve) => { release = resolve; });
  await page.unrouteAll();
  await page.route(new RegExp(`/api/purchasing/orders/${order.id}(\\?|$)`), async (route) => { await again; return route.continue(); });
  await page.goto(`/purchases/receipts/new?orderId=${order.id}`);
  await btn(page, 'Bring in its lines').click();
  await expect(page.getByRole('status').filter({ hasText: 'Loading…' })).toBeVisible();
  release();
  await expect(page.getByText(`Against purchase order ${number} from`)).toBeVisible();
  await expect(page.getByLabel('Received', { exact: true })).toHaveCount(1);
});
