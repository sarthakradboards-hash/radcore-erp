// NOT COMMITTED: e2e's shared seeding for #769, #770 and #771, tested merged.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import pg from 'pg';
import { expect, expectAccessible } from './fixtures.ts';
import { apiSignIn, seedPerson, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

export const today = indiaDate(new Date());
export const earlier = indiaDate(new Date(Date.now() - 10 * 86_400_000));
export const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
export async function call<T>(r: APIRequestContext, method: 'get' | 'post' | 'put' | 'delete', path: string, data?: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT']}`;
  const res = method === 'get' ? await r.get(`/api${path}`) : await r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}
export async function sql(text: string, values: unknown[] = [], forced = false) {
  const db = new pg.Client({ connectionString: process.env['E2E_SEED_DATABASE_URL']! });
  await db.connect();
  try {
    await db.query('begin');
    await db.query("select set_config('app.principal', 'system:e2e-seed', true)");
    if (forced) await db.query('set local session_replication_role = replica');
    const r = await db.query(text, values);
    await db.query('commit');
    return r.rows as Record<string, unknown>[];
  } finally { await db.end(); }
}
/** Signs a fresh person of `role` into this page's own (signed-out) context. */
export async function as(page: Page, baseURL: string, role: string, name?: string) {
  const who = await seedPerson(role, name === undefined ? {} : { name });
  const own = await apiSignIn(baseURL, who.email);
  await page.context().addCookies((await own.storageState()).cookies);
  return { api: own, who };
}
export const main = (page: Page) => page.locator('#main');
export const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
/** The app's own theme choice (lib/theme.ts): emulateMedia alone leaves it light. Holds after a reload too, and says so if it didn't take. */
export async function theme(page: Page, to: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: to });
  await page.evaluate((x) => { localStorage.setItem('radcore-theme', x); document.documentElement.dataset['theme'] = x; }, to);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(to);
}
/** 320 px wide: nothing sideways and axe clean, light and dark, then back to the width it was. */
export async function narrow(page: Page, dark = true) {
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
  if (dark) {
    await theme(page, 'dark');
    await expectAccessible(page);
    await theme(page, 'light');
  }
  await page.setViewportSize(wide);
}
/** What has the focus, as a person would name it. */
export const focused = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null;
  return el === null || el === document.body ? 'BODY' : `${el.tagName}:${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 60)}`;
});

export type Doc = { id: string; number: string };
/** A dealer with an overdue invoice (1,050.00), one not yet due (2,100.00), a cancelled one and a draft; and another customer with one quote. */
export async function seedSales(browser: Browser, baseURL: string, couriers: string[] = []) {
  const u = randomUUID().slice(0, 6).toUpperCase();
  const DEALER = `Odoo dealer ${u}`, OTHER = `Odoo other ${u}`;
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL });
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL });
  try {
    const r = admin.request, o = owner.request;
    await openYearFor(earlier); await openYearFor(today);
    await call(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
    const { id: categoryId } = await call<{ id: string }>(r, 'post', '/item-categories', { name: `Odoo goods ${u}` });
    const { id: itemId } = await call<{ id: string }>(r, 'post', '/items', { sku: `OD-${u}`, name: `Odoo part ${u}`, categoryId, hsn: '9503', unit: 'NOS',
      barcode: null, serialised: false, hasChassis: false, purchasePrice: '500' });
    const { id: locationId } = await call<{ id: string }>(r, 'post', '/stock/locations', { code: `OD-${u}`, name: `Odoo store ${u}`, kind: 'store' });
    const batchId = (await receiveStock([{ itemId, qty: '20', rate: '500' }], locationId, earlier))[itemId]!;
    const party = async (name: string, kinds: string[]) => (await call<{ id: string }>(r, 'post', '/parties', { name, kinds, gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: `${u} Estate`, addressLine2: null, city: 'Pune', pincode: '411001' })).id;
    const dealerId = await party(DEALER, ['customer', 'dealer']);
    const otherId = await party(OTHER, ['customer']);
    const supplierId = await party(`Odoo supplier ${u}`, ['supplier']);
    await call(r, 'put', `/parties/${dealerId}/credit`, { id: dealerId, creditDays: 5, creditLimit: '1000000.00', reason: 'E2E: terms' });
    const list = await call<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `Odoo list ${u}`, taxInclusive: false });
    await call(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId, rate: '1000.00' }] });
    await call(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    const pending = await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/price-list?input=${enc({ filter: {}, limit: 100 })}`);
    const request = pending.items.find((p) => p.recordId === list.draftId)!.id;
    const { versionHash } = await call<{ versionHash: string }>(o, 'get', `/approvals/price-list/${request}?input=${enc({ id: request })}`);
    await call(o, 'post', `/approvals/price-list/${request}/decision`, { id: request, decision: 'approve', versionHash });
    await call(o, 'put', `/sales/party-price-lists/${dealerId}`, { partyId: dealerId, priceListId: list.id, reason: 'E2E: price list' });
    // In force since before the backdated sale: a seed only, past the guard no screen can pass.
    await sql('update radcore.price_list_versions set in_force_from = $2 where id = $1', [list.draftId, '2026-04-01'], true);
    const lines = (qty: string) => [{ itemId, qty, rate: '1000.00', discountPercent: '0' }];
    const invoice = async (qty: string, businessDate: string, post = true): Promise<Doc> => {
      const order = await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: dealerId, businessDate, notes: null, lines: lines(qty) });
      await call(r, 'post', `/sales/orders/${order.id}/confirm`, { id: order.id });
      const so = await call<{ lines: { id: string }[] }>(r, 'get', `/sales/orders/${order.id}?input=${enc({ id: order.id })}`);
      const dn = await call<{ id: string }>(r, 'post', '/sales/deliveries', { orderId: order.id, locationId, businessDate, notes: null,
        lines: [{ orderLineId: so.lines[0]!.id, qty, batches: [{ batchId, qty }], serials: [] }] });
      await call(r, 'post', `/sales/deliveries/${dn.id}/post`, { id: dn.id });
      const done = await call<{ lines: { id: string }[] }>(r, 'get', `/sales/deliveries/${dn.id}?input=${enc({ id: dn.id })}`);
      const draft = await call<{ id: string }>(r, 'post', '/sales/invoices', { partyId: dealerId, businessDate, notes: null, shipTo: null,
        lines: [{ deliveryLineId: done.lines[0]!.id, qty }] });
      if (!post) return { id: draft.id, number: '' };
      return { id: draft.id, number: (await call<{ number: string }>(businessDate < today ? o : r, 'post', `/sales/invoices/${draft.id}/post`, { id: draft.id })).number };
    };
    const open = await invoice('2', today);
    const cancelled = await invoice('1', today);
    await call(r, 'post', `/sales/invoices/${cancelled.id}/cancel`, { id: cancelled.id, businessDate: today, reason: 'E2E: raised twice' });
    const draft = await invoice('1', today, false);
    // One order sent in several deliveries, each by its own courier.
    let sent: string | null = null;
    if (couriers.length > 0) {
      const order = await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: dealerId, businessDate: today, notes: null, lines: lines(String(couriers.length)) }); sent = order.id;
      await call(r, 'post', `/sales/orders/${order.id}/confirm`, { id: order.id });
      const so = await call<{ lines: { id: string }[] }>(r, 'get', `/sales/orders/${order.id}?input=${enc({ id: order.id })}`);
      for (const [i, name] of couriers.entries()) {
        const dn = await call<{ id: string }>(r, 'post', '/sales/deliveries', { orderId: order.id, locationId, businessDate: today, notes: null, lines: [{ orderLineId: so.lines[0]!.id, qty: '1', batches: [{ batchId, qty: '1' }], serials: [] }] });
        await call(r, 'post', `/sales/deliveries/${dn.id}/post`, { id: dn.id });
        await call(r, 'put', `/sales/deliveries/${dn.id}/courier`, { id: dn.id, courier: { name, trackingNumber: `12345678901${i}` } });
      }
    }
    // Last: with a bill past its credit days, the next sale would rightly need an override.
    const overdue = await invoice('1', earlier);
    await call(r, 'post', '/sales/quotes', { partyId: otherId, businessDate: today, validUntil: null, notes: null, lines: lines('3') });
    return { u, DEALER, OTHER, sent, locationId, batchId, listId: list.id, dealerId, otherId, supplierId, itemId, overdue, open, cancelled, draft };
  } finally { await admin.close(); await owner.close(); }
}
