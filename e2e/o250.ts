// NOT COMMITTED: made-up data for RAD-250 (#783 and #784 merged). Each short-batch check has an item of its own: B1 holds 3, B2 holds 17.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { quantityString, unitPriceString } from '@radcore/lib-common';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { postDocument, SOURCE_TABLE } from '../tools/stock-posting.ts';
import { expect } from './fixtures.ts';
import { btn, call, enc, sql, today } from './o3.ts';
import { stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

export const u = randomUUID().slice(0, 6).toUpperCase();
export const STORE = `OB store ${u}`, BACK = `OB returns ${u}`, REJECTS = `OB rejects ${u}`, REJECTS_TWO = `OB rejects two ${u}`;
export const BUYER = `OB buyer ${u}`;
export const CHASSIS = [1, 2, 3].map((n) => `MB4${u}${n}`);
const KINDS = ['invoice', 'quick', 'two', 'moved', 'credit', 'race', 'plain', 'bought', 'free'] as const;
type Kind = (typeof KINDS)[number];
export const item = (k: Kind | 'delivery' | 'scooter') => items[k]!;
const items: Record<string, { id: string; name: string; sku: string }> = {};
export const ids = { store: '', back: '', rejects: '', rejectsTwo: '', buyer: '', supplier: '' };

/** The real stock engine, as e2e/seed-stock.ts does it, with the batches named. Answers each batch number's id. */
export async function receive(itemId: string, locationId: string, batches: { no: string; qty: string }[], units?: { serialNo: string; chassisNo: string }[]) {
  const app = new pg.Pool({ connectionString: process.env['E2E_DATABASE_URL']!, max: 1 });
  try {
    const qty = String(batches.reduce((s, b) => s + Number(b.qty), 0));
    await runInTransaction(createDatabase(app), { readOnly: false, isolation: 'read committed' }, { kind: 'system', name: 'e2e-seed-stock', permissions: [] }, randomUUID(), async (ctx) => {
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: today, ins: [{ itemId, locationId,
        qty: quantityString().parse(qty), rate: unitPriceString().parse('30'), ...(units === undefined ? {} : { units }),
        batches: batches.map((b) => ({ batchNo: b.no, qty: quantityString().parse(b.qty) })) }] });
    });
  } finally { await app.end(); }
}
export const batchId = async (itemId: string, no: string) =>
  String((await sql('select id from radcore.batches where item_id = $1 and batch_no = $2', [itemId, no]))[0]!['id']);

export async function approve(o: APIRequestContext, kind: string, recordId: string) {
  const pending = await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/${kind}?input=${enc({ filter: {}, limit: 100 })}`);
  const id = pending.items.find((p) => p.recordId === recordId)!.id;
  const { versionHash } = await call<{ versionHash: string }>(o, 'get', `/approvals/${kind}/${id}?input=${enc({ id })}`);
  await call(o, 'post', `/approvals/${kind}/${id}/decision`, { id, decision: 'approve', versionHash });
}

/** Runs `work` as the admin and the owner, by API only. */
export async function behind<T>(browser: Browser, baseURL: string, work: (admin: APIRequestContext, owner: APIRequestContext) => Promise<T>): Promise<T> {
  const a = await browser.newContext({ storageState: stateFor('admin'), baseURL }), o = await browser.newContext({ storageState: stateFor('owner'), baseURL });
  try { return await work(a.request, o.request); } finally { await a.close(); await o.close(); }
}

let seeded = false;
export async function seed(browser: Browser, baseURL: string) {
  if (seeded) return; // both files, one worker
  await openYearFor(today);
  await behind(browser, baseURL, async (r, o) => {
    await call(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
    await call(r, 'put', '/gst/rates', { hsn: '4901', effectiveFrom: '2020-01-01', rate: '0', source: 'E2E notification', note: null, reason: 'E2E: no GST' });
    const { id: categoryId } = await call<{ id: string }>(r, 'post', '/item-categories', { name: `OB goods ${u}` });
    const add = async (k: string, name: string, serialised = false) => {
      const sku = `OB${k.toUpperCase()}-${u}`;
      const { id } = await call<{ id: string }>(r, 'post', '/items', { sku, name, categoryId, hsn: k === 'free' ? '4901' : '9503', unit: 'NOS', barcode: null, serialised, hasChassis: serialised, purchasePrice: '30' });
      items[k] = { id, name, sku };
      return id;
    };
    const place = async (n: string, name: string, kind: string) => (await call<{ id: string }>(r, 'post', '/stock/locations', { code: `OB${n}-${u}`, name, kind })).id;
    ids.store = await place('S', STORE, 'store');
    ids.back = await place('B', BACK, 'store');
    ids.rejects = await place('R', REJECTS, 'rejected');
    ids.rejectsTwo = await place('T', REJECTS_TWO, 'rejected');
    for (const k of KINDS) await add(k, `OB ${k} ${u}`);
    // The longest name a refusal has to carry at 320 px.
    await add('delivery', `OB delivery part with a long name, as a supplier's catalogue would give it ${u}`);
    await add('scooter', `OB scooter ${u}`, true);
    for (const k of Object.keys(items)) {
      if (k === 'bought') continue;
      if (k === 'scooter') await receive(items[k]!.id, ids.store, [{ no: 'B1', qty: '3' }], CHASSIS.map((c) => ({ serialNo: `S${c}`, chassisNo: c })));
      else await receive(items[k]!.id, ids.store, k === 'plain' || k === 'free' ? [{ no: 'B1', qty: '900' }] : [{ no: 'B1', qty: '3' }, { no: 'B2', qty: '17' }]);
    }
    await receive(items['credit']!.id, ids.back, [{ no: 'B9', qty: '5' }]);
    const list = await call<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `OB list ${u}`, taxInclusive: false });
    await call(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: Object.values(items).map((i) => ({ itemId: i.id, rate: '100.00' })) });
    await call(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    await approve(o, 'price-list', list.draftId);
    await call(r, 'put', '/settings/sales.default_price_list', { value: list.id, reason: 'E2E: the counter default list' });
    const party = async (name: string, kinds: string[]) => (await call<{ id: string }>(r, 'post', '/parties', { name, kinds, gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: `${u} Road`, addressLine2: null, city: 'Pune', pincode: '411001' })).id;
    ids.buyer = await party(BUYER, ['customer']);
    ids.supplier = await party(`OB supplier ${u}`, ['supplier']);
    await call(r, 'put', `/parties/${ids.buyer}/credit`, { id: ids.buyer, creditDays: 30, creditLimit: '1000000.00', reason: 'E2E: terms' });
  });
  seeded = true;
}

/** A sale by API, unpaid, to the named customer. */
export const sell = (r: APIRequestContext, itemId: string, locationId: string, batch: string, qty: string, serials: string[] = []) =>
  call<{ invoice: { id: string; number: string }; order: { id: string }; delivery: { id: string } }>(r, 'post', '/sales/quick-bills', { partyId: ids.buyer, businessDate: today, locationId, notes: null,
    lines: [{ itemId, qty, rate: '100.00', discountPercent: '0', batches: [{ batchId: batch, qty }], serials }], payments: [] });

/** A confirmed order for `lines`, and its delivery as a draft taking all of each from the batch named. */
export async function draftDelivery(r: APIRequestContext, lines: { itemId: string; qty: string; batch: string; serials?: string[] }[]) {
  const order = await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: ids.buyer, businessDate: today, notes: null,
    lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty, rate: '100.00', discountPercent: '0' })) });
  await call(r, 'post', `/sales/orders/${order.id}/confirm`, { id: order.id });
  const so = await call<{ lines: { id: string }[] }>(r, 'get', `/sales/orders/${order.id}?input=${enc({ id: order.id })}`);
  return (await call<{ id: string }>(r, 'post', '/sales/deliveries', { orderId: order.id, locationId: ids.store, businessDate: today, notes: null,
    lines: lines.map((l, i) => ({ orderLineId: so.lines[i]!.id, qty: l.qty, batches: [{ batchId: l.batch, qty: l.qty }], serials: l.serials ?? [] })) })).id;
}

/** How many documents and movements there are: unchanged by a refused save. */
export const counts = async () => (await sql(`select (select count(*) from radcore.sales_orders)::int orders, (select count(*) from radcore.deliveries)::int deliveries,
  (select count(*) from radcore.invoices)::int invoices, (select count(*) from radcore.stock_movements)::int movements, (select count(*) from radcore.stock_transfers)::int transfers,
  (select count(*) from radcore.payments)::int payments, (select count(*) from radcore.sales_orders where status = 'draft')::int held`))[0]!;

/** Only the refusals made on purpose: each a 422 answer to a POST of `path`, never a 500. */
export const refusedOnly = (problems: string[], path: RegExp, times: number) => {
  const got = problems.splice(0);
  expect(got.filter((p) => !(p.startsWith('HTTP 422: POST') && path.test(p)))).toEqual([]);
  expect(got).toHaveLength(times);
};

/** Adds an item from the tiles; its ticket line. */
export async function add(page: Page, k: Kind | 'delivery' | 'scooter') {
  await page.getByRole('searchbox', { name: 'Search or scan' }).fill(item(k).sku);
  await page.locator('.quick-tile').filter({ hasText: item(k).sku }).click();
  const line = page.getByRole('group', { name: item(k).name });
  await expect(line).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search or scan' }).fill('');
  return line;
}
export async function customer(page: Page, box: string, name = BUYER) {
  const c = page.getByRole('combobox', { name: box, exact: true });
  await c.fill(name);
  await page.getByRole('option', { name, exact: true }).click();
  await expect(c).toHaveValue(name);
}
export const from = (page: Page) => page.getByLabel('Goods leave from').selectOption({ label: STORE });
export const fact = (page: Page, term: string) => page.locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');
export const payment = (page: Page) => page.getByRole('heading', { name: 'Payment', exact: true, level: 2 });
/** Quick bill on its payment step for the named customer, one plain item, the figures in. */
export async function toPayment(page: Page) {
  await page.goto(`/sales/quick-bill?party=${ids.buyer}`);
  await from(page);
  await add(page, 'plain');
  await expect(fact(page, 'Total')).toHaveText('₹105.00');
  await btn(page, 'Go to payment').click();
  await expect(payment(page)).toBeFocused();
  await expect(fact(page, 'Left unpaid')).toHaveText('₹105.00');
  await expect(btn(page, 'Validate')).toBeEnabled();
}
