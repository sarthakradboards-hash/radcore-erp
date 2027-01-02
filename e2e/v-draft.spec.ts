// Test round only, never merged (RAD-277, #999): a draft invoice shows the figures posting stores. Made-up data.
import { randomInt, randomUUID } from 'node:crypto';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedCompany, seedPerson, stateFor, withDb } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ mode: 'default', timeout: 180_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
const N = (what: string, v: unknown) => console.log(`VD ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const hsn = () => `95${String(randomInt(0, 1_000_000)).padStart(6, '0')}`;
const H18 = hsn(), H5 = hsn(), GONE = `9999${String(randomInt(0, 10_000)).padStart(4, '0')}`;
let r: APIRequestContext, locationId = '', near = '', far = '', items: Record<'a' | 'b' | 'c', string>, batches: Record<string, string>;

async function api<T = { id: string }>(on: APIRequestContext, method: 'get' | 'post' | 'put', path: string, data?: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = method === 'get' ? await on.get(`/api${path}`) : await on[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T;
}
const rateOf = (code: string, rate: string) => api(r, 'put', '/gst/rates', { hsn: code, effectiveFrom: '2020-01-01', rate, source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
type Line = { itemId: string; qty: string; rate: string; discountPercent: string };
/** A draft invoice of everything on one posted delivery; `bill` changes what is billed. */
async function draftOf(partyId: string, lines: Line[]) {
  const order = await api(r, 'post', '/sales/orders', { partyId, businessDate: today, notes: null, lines }); await api(r, 'post', `/sales/orders/${order.id}/confirm`, { id: order.id });
  const { lines: ordered } = await api<{ lines: { id: string }[] }>(r, 'get', `/sales/orders/${order.id}?input=${enc({ id: order.id })}`);
  const delivery = await api(r, 'post', '/sales/deliveries', { orderId: order.id, locationId, businessDate: today, notes: null,
    lines: lines.map((l, i) => ({ orderLineId: ordered[i]!.id, qty: l.qty, batches: [{ batchId: batches[l.itemId]!, qty: l.qty }], serials: [] })) });
  await api(r, 'post', `/sales/deliveries/${delivery.id}/post`, { id: delivery.id });
  const out = await api<{ lines: { id: string }[] }>(r, 'get', `/sales/deliveries/${delivery.id}?input=${enc({ id: delivery.id })}`);
  const body = (qtys: string[]) => ({ partyId, businessDate: today, notes: null, shipTo: null, lines: qtys.map((qty, i) => ({ deliveryLineId: out.lines[i]!.id, qty })) });
  const { id } = await api(r, 'post', '/sales/invoices', body(lines.map((l) => l.qty)));
  return { id, bill: (qtys: string[]) => api(r, 'put', `/sales/invoices/${id}`, { id, ...body(qtys) }) };
}

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  await seedCompany(); await openYearFor(today);
  r = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Draft setup ${u}` })).email);
  await rateOf(H18, '18'); await rateOf(H5, '5');
  const { id: categoryId } = await api(r, 'post', '/item-categories', { name: `Draft goods ${u}` });
  const item = async (key: string, code: string) => (await api(r, 'post', '/items', { sku: `DR${key}-${u}`, name: `Draft part ${key} ${u}`, categoryId, hsn: code, unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '50' })).id;
  items = { a: await item('A', H18), b: await item('B', H5), c: await item('C', H18) };
  ({ id: locationId } = await api(r, 'post', '/stock/locations', { code: `DR-${u}`, name: `Draft store ${u}`, kind: 'store' }));
  batches = await receiveStock(Object.values(items).map((itemId) => ({ itemId, qty: '50', rate: '50' })), locationId, today);
  // Listed below what is charged, so the discount needs nobody's approval.
  const list = await api<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `Draft list ${u}`, taxInclusive: false });
  await api(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: Object.values(items).map((itemId) => ({ itemId, rate: '100.00' })) });
  await api(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
  const c = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }), o = c.request;
  const pending = await api<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/price-list?input=${enc({ filter: {}, limit: 100 })}`), ask = pending.items.find((p) => p.recordId === list.draftId)!.id;
  const { versionHash } = await api<{ versionHash: string }>(o, 'get', `/approvals/price-list/${ask}?input=${enc({ id: ask })}`);
  await api(o, 'post', `/approvals/price-list/${ask}/decision`, { id: ask, decision: 'approve', versionHash });
  const party = async (name: string, stateCode: string) => {
    const { id } = await api(r, 'post', '/parties', { name: `${name} ${u}`, kinds: ['customer', 'dealer'], gstin: null, pan: null, composition: false, stateCode, phone: null, email: null, addressLine1: '1 Test Road', addressLine2: null, city: 'Testville', pincode: stateCode === '27' ? '411001' : '560001' });
    await api(r, 'put', `/parties/${id}/credit`, { id, creditDays: 30, creditLimit: '1000000.00', reason: 'E2E: terms' }); await api(o, 'put', `/sales/party-price-lists/${id}`, { partyId: id, priceListId: list.id, reason: 'E2E: price list' }); return id;
  };
  near = await party('Draft near', '27'); far = await party('Draft far', '29'); await c.close();
});
test.afterAll(async () => { await r?.dispose(); });

const open = async (page: Page, id: string, title: string | RegExp = 'Draft invoice') => { await page.goto(`/sales/invoices/${id}`); await expect(page.getByRole('heading', { level: 1 })).toHaveText(title); };
const totals = (page: Page) => page.locator('dl[aria-label^="Totals of"]');
/** Everything a person can read off the page's figures: the totals by name, and each line's cells. */
const figures = async (page: Page) => {
  await expect(totals(page)).toBeVisible();
  const sums = await totals(page).evaluate((dl) => Object.fromEntries([...dl.querySelectorAll('dt')].map((d) => [d.textContent!, (d.nextElementSibling as HTMLElement).innerText.trim()])));
  const lines = await page.getByRole('table', { name: /^Lines/ }).evaluate((t) => [...t.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent!.trim())));
  // The HSN is checked on its own (d4): it is not a figure.
  return { sums, lines: lines.map((l) => l.filter((_, i) => i !== 1)) };
};
const digits = (s: string | undefined) => (s ?? '').replace(/[−–]/g, '-').replace(/[^\d.-]/g, '');
const plain = (sums: Record<string, string>) => Object.fromEntries(Object.entries(sums).map(([k, v]) => [k, digits(v)]));
const NOTE = 'These are a draft’s figures, worked out now. They can change until it’s posted.';
const looks = async (page: Page, scope?: Locator) => {
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((v) => { localStorage.setItem('radcore-theme', v); }, theme); await page.reload(); await expect(page.getByRole('heading', { level: 1 })).toBeVisible(); if (scope !== undefined) await expect(scope).toBeVisible();
    if (theme === 'dark') await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    for (const width of [1366, 768, 390, 320]) { await page.setViewportSize({ width, height: 768 }); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `sideways at ${width}`).toBeLessThanOrEqual(0); if (width === 1366 || width === 320) await expectAccessible(page); }
    await page.setViewportSize({ width: 1366, height: 768 });
  }
  await page.evaluate(() => { localStorage.setItem('radcore-theme', 'light'); }); await page.reload();
};
const confirm = async (page: Page) => { await page.getByRole('button', { name: 'Confirm', exact: true }).click(); const d = page.getByRole('dialog', { name: 'Confirm this invoice?' }).or(page.getByRole('alertdialog', { name: 'Confirm this invoice?' })); await expect(d).toBeVisible(); await d.getByRole('button', { name: 'Confirm', exact: true }).click(); return d; };
const LINES = (): Line[] => [{ itemId: items.a, qty: '3', rate: '345.55', discountPercent: '7.5' }, { itemId: items.b, qty: '1', rate: '150.45', discountPercent: '0' }];

// By hand: 3 × 345.55 less 7.5% = 958.90, tax 172.60; 150.45, tax 7.52. Value 1,109.35; with tax 1,289.47, rounded 1,289.00.
for (const [where, want] of [['in the state', { 'Taxable value': '1109.35', CGST: '90.06', SGST: '90.06', IGST: '0.00', Cess: '0.00', 'Round-off': '-0.47', Total: '1289.00' }],
  ['in another state', { 'Taxable value': '1109.35', CGST: '0.00', SGST: '0.00', IGST: '180.12', Cess: '0.00', 'Round-off': '-0.47', Total: '1289.00' }]] as const) {
  test(`d1 two GST rates and a discount, buyer ${where}: the draft’s figures are right, and posting changes none`, async ({ page }) => {
    const { id } = await draftOf(where === 'in the state' ? near : far, LINES()); await open(page, id);
    const draft = await figures(page); N(`draft ${where}`, draft); expect(plain(draft.sums)).toEqual(want); expect(draft.lines).toHaveLength(2); for (const l of draft.lines) expect(l.at(-1)).not.toBe('');
    await expect(page.getByText(NOTE, { exact: true })).toBeVisible(); await expect(page.locator('#main')).toContainText('Draft total'); await expect(page.locator('#main')).not.toContainText('Worked out when');
    if (where === 'in the state') await looks(page, totals(page));
    await confirm(page); await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Invoice \S+/); await expect(page.getByText(NOTE, { exact: true })).toHaveCount(0); await expect(page.locator('#main')).not.toContainText('Draft total');
    const posted = await figures(page); expect(posted).toEqual(draft); await page.reload(); await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Invoice \S+/); expect(await figures(page)).toEqual(draft);
  });
}
/** The Total cell of one invoice's row, what every row's says, and the table's own sum. */
const listed = async (page: Page, table: Locator, id: string) => {
  const row = table.getByRole('row').filter({ has: page.locator(`a[href="/sales/invoices/${id}"]`) }); await expect(row).toHaveCount(1);
  return table.evaluate((t, href) => {
    const n = [...t.querySelectorAll('thead th')].findIndex((h) => /^Invoice total/.test(h.textContent!.trim())), at = (tr: Element) => tr.children[n]!.textContent!.trim();
    const foot = t.querySelector('tfoot tr'); return { mine: at(t.querySelector(`a[href="${href}"]`)!.closest('tr')!), all: [...t.querySelectorAll('tbody tr[data-row]')].map(at), sum: foot === null ? null : at(foot) };
  }, `/sales/invoices/${id}`);
};
const DASH = '—No total until it’s posted';
test('d2 an edited draft shows its new figures; the invoice list and the customer’s page show a dash for it until it’s posted', async ({ page }) => {
  const { id, bill } = await draftOf(near, LINES()); await open(page, id); const before = await figures(page); await bill(['2', '1']); await open(page, id);
  // 2 × 345.55 less 7.5% = 639.27, tax 115.07 (57.53 or 57.54 a head); value 789.72.
  const now = await figures(page); N('edited', now.sums); expect(now).not.toEqual(before); expect(plain(now.sums)['Taxable value']).toBe('789.72');
  const invoices = page.getByRole('table', { name: /^Invoices/ }), theirs = page.getByRole('table', { name: 'Invoices of this party' });
  const both = async (want: string) => {
    await page.goto('/sales/invoices'); const l = await listed(page, invoices, id); N('the list', l); expect(l.mine).toBe(want); expect(l.all).not.toContain('₹0.00');
    // The sum is of the invoices that have a total: a draft adds nothing to it.
    expect(l.sum).not.toBeNull(); expect(Number(digits(l.sum!))).toBeCloseTo(l.all.filter((x) => x !== DASH).reduce((a, x) => a + Number(digits(x)), 0), 2);
    if (want === DASH) await looks(page, invoices);
    await page.goto(`/admin/parties/${near}`); await page.getByRole('tab', { name: 'Invoices', exact: true }).click(); const p = await listed(page, theirs, id); N('the customer’s page', p); expect(p.mine).toBe(want); expect(p.all).not.toContain('₹0.00');
  };
  await both(DASH);
  await open(page, id); await confirm(page); await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Invoice \S+/); expect(await figures(page)).toEqual(now); await both(now.sums['Total']!);
});
test.describe('d3', () => {
  test.use({ expectedStatuses: [400, 409, 422] });
  test('d3 no GST rate for an item: the draft says why, shows no totals, is refused in words, and works once the rate is there', async ({ page }) => {
    const { id } = await draftOf(near, [LINES()[0]!, { itemId: items.c, qty: '1', rate: '200.00', discountPercent: '0' }]);
    await withDb(async (db) => { await db.query("with p as (select set_config('app.principal', 'system:test', true)) update radcore.items set hsn = $2 from p where id = $1", [items.c, GONE]); });
    await open(page, id); const said = page.locator('#main').getByText(`No GST rate covers HSN ${GONE}`); await expect(said).toBeVisible(); N('why', await said.innerText());
    await expect(totals(page)).toHaveCount(0); await expect(page.locator('#main')).not.toContainText('Draft total'); await expect(page.getByText(NOTE, { exact: true })).toHaveCount(0);
    const cells = await page.getByRole('table', { name: /^Lines/ }).evaluate((t) => [...t.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent!.trim()))); N('lines without a rate', cells); for (const l of cells) expect(l.slice(-4)).toEqual(['', '', '', '']);
    await looks(page, said);
    const d = await confirm(page); await expect(d.getByRole('alert')).toBeVisible(); N('refused', await d.getByRole('alert').innerText()); await expect(d.getByRole('alert')).toContainText(/GST rate/); await expect(page.locator('#main h1')).toHaveText('Draft invoice');
    await rateOf(GONE, '12'); await open(page, id); const draft = await figures(page); N('with its rate', draft.sums); expect(plain(draft.sums)['Taxable value']).toBe('1158.90');
    await confirm(page); await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Invoice \S+/); expect(await figures(page)).toEqual(draft);
  });
});
test('d4 a draft’s lines show each item’s HSN, the same one as once posted', async ({ page }) => {
  const { id } = await draftOf(near, LINES()); await open(page, id); const codes = () => page.getByRole('table', { name: /^Lines/ }).evaluate((t) => { const n = [...t.querySelectorAll('thead th')].findIndex((h) => /HSN/.test(h.textContent!)); return [...t.querySelectorAll<HTMLElement>('tbody tr')].map((tr) => (tr.children[n] as HTMLElement).innerText.trim()); });
  await expect(totals(page)).toBeVisible(); const draft = await codes(); N('HSN on the draft', draft); await confirm(page); await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Invoice \S+/); expect(await codes()).toEqual([H18, H5]); expect(draft).toEqual([H18, H5]);
});
