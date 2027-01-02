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
  const res = method === 'get' ? await r.get(`/api${path}`, { headers: { 'sec-fetch-site': 'same-origin' } }) : await r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin, 'sec-fetch-site': 'same-origin' } });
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
/** 320 px wide: nothing sideways and axe clean, light and dark, then back to the width it was. */
export async function narrow(page: Page, dark = true) {
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
  if (dark) {
    await page.emulateMedia({ colorScheme: 'dark' });
    await expectAccessible(page);
    await page.emulateMedia({ colorScheme: 'light' });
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
export async function seedSales(browser: Browser, baseURL: string) {
  const u = randomUUID().slice(0, 6).toUpperCase();
  const DEALER = `Shree Venkateshwara Electric Scooters and Components Trading Company Private Limited ${u}`, OTHER = `Thiruvananthapuram Padmanabhaswamy Cooperative Wholesale Society ${u}`;
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL });
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL });
  try {
    const r = admin.request, o = owner.request;
    await openYearFor(earlier); await openYearFor(today);
    await call(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
    const { id: categoryId } = await call<{ id: string }>(r, 'post', '/item-categories', { name: `Odoo goods ${u}` });
    const { id: itemId } = await call<{ id: string }>(r, 'post', '/items', { sku: `OD-${u}`, name: `Rear shock absorber assembly with adjustable preload for the RadBoard Urban Commuter 2000W ${u}`, categoryId, hsn: '9503', unit: 'NOS',
      barcode: null, serialised: false, hasChassis: false, purchasePrice: '1' });
    const { id: locationId } = await call<{ id: string }>(r, 'post', '/stock/locations', { code: `OD-${u}`, name: `Bhiwandi central warehouse and returns processing store ${u}`, kind: 'store' });
    const batchId = (await receiveStock([{ itemId, qty: '150000', rate: '1' }], locationId, earlier))[itemId]!;
    const party = async (name: string, kinds: string[]) => (await call<{ id: string }>(r, 'post', '/parties', { name, kinds, gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: `${u} Estate`, addressLine2: null, city: 'Pune', pincode: '411001' })).id;
    const dealerId = await party(DEALER, ['customer', 'dealer']);
    const otherId = await party(OTHER, ['customer']);
    const supplierId = await party(`Coimbatore Precision Castings and Electromechanical Assemblies Private Limited ${u}`, ['supplier']);
    await call(r, 'put', `/parties/${dealerId}/credit`, { id: dealerId, creditDays: 5, creditLimit: '1000000.00', reason: 'E2E: terms' });
    const list = await call<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `Odoo list ${u}`, taxInclusive: false });
    await call(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId, rate: '2.00' }] });
    await call(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    const pending = await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/price-list?input=${enc({ filter: {}, limit: 100 })}`);
    const request = pending.items.find((p) => p.recordId === list.draftId)!.id;
    const { versionHash } = await call<{ versionHash: string }>(o, 'get', `/approvals/price-list/${request}?input=${enc({ id: request })}`);
    await call(o, 'post', `/approvals/price-list/${request}/decision`, { id: request, decision: 'approve', versionHash });
    await call(o, 'put', `/sales/party-price-lists/${dealerId}`, { partyId: dealerId, priceListId: list.id, reason: 'E2E: price list' });
    // In force since before the backdated sale: a seed only, past the guard no screen can pass.
    await sql('update radcore.price_list_versions set in_force_from = $2 where id = $1', [list.draftId, '2026-04-01'], true);
    const lines = (qty: string) => [{ itemId, qty, rate: '2.00', discountPercent: '0' }];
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
    const open = await invoice('1500', today);
    const cancelled = await invoice('1000', today);
    await call(r, 'post', `/sales/invoices/${cancelled.id}/cancel`, { id: cancelled.id, businessDate: today, reason: 'E2E: raised twice' });
    const draft = await invoice('1234', today, false);
    // Last: with a bill past its credit days, the next sale would rightly need an override.
    const overdue = await invoice('1', earlier);
    await call(r, 'post', '/sales/quotes', { partyId: otherId, businessDate: today, validUntil: null, notes: null, lines: lines('100000') });
    return { locationId, batchId, u, DEALER, OTHER, dealerId, otherId, supplierId, itemId, overdue, open, cancelled, draft };
  } finally { await admin.close(); await owner.close(); }
}

/** What a page gets wrong at this width, as words: sideways scroll, text past the screen, a word broken in two, text cut off, text over other text. */
export const faults = (page: Page) => page.evaluate(() => {
  const out: string[] = [], root = document.querySelector('#main') ?? document.body, wide = document.documentElement.clientWidth;
  const side = document.documentElement.scrollWidth - wide; if (side > 0) out.push(`page scrolls sideways ${side}px`);
  const boxes: { t: string; r: DOMRect; e: Element }[] = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) {
    const p = n.parentElement!, text = (n.textContent ?? '').trim(); if (text === '' || p.closest('.visually-hidden, option, script, style, [hidden], svg') !== null) continue;
    const st = getComputedStyle(p); if (st.visibility === 'hidden' || p.getClientRects().length === 0) continue;
    let clipped = false; for (let e: Element | null = p; e !== null && e !== root; e = e.parentElement) if (getComputedStyle(e).clipPath === 'inset(50%)' || getComputedStyle(e).position === 'sticky') clipped = true; if (clipped) continue;
    let scroller = false; for (let e: Element | null = p; e !== null && e !== root; e = e.parentElement) if (/auto|scroll/.test(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1) scroller = true;
    const all = document.createRange(); all.selectNodeContents(n); const rs = Array.from(all.getClientRects()).filter((x) => x.width > 1);
    for (const x of rs) { if (!scroller && (x.right > wide + 1 || x.left < -1)) { out.push(`past the screen: ${text.slice(0, 70)}`); break; } }
    for (const m of (n.textContent ?? '').matchAll(/[^\s/-]+/g)) { const g = document.createRange(); g.setStart(n, m.index); g.setEnd(n, m.index + m[0].length); const parts = Array.from(g.getClientRects()).filter((x) => x.width > 0);
      if (new Set(parts.map((x) => Math.round(x.top / 4))).size > 1 && !m[0].includes('@')) out.push(`broken word: ${m[0]} (${Math.round(parts.reduce((a, x) => a + x.width, 0))}px in ${p.tagName.toLowerCase()} of ${Math.round(p.getBoundingClientRect().width)}px)`); }
    if (!scroller) for (const x of rs) boxes.push({ t: text, r: x, e: p });
  }
  for (const e of root.querySelectorAll<HTMLElement>('*')) { if (e.closest('.visually-hidden, svg, select, textarea') !== null || e.scrollWidth <= e.clientWidth + 2 || e.clientWidth < 3) continue; const ox = getComputedStyle(e).overflowX; if (/hidden|clip/.test(ox) && e.clientWidth > 1) out.push(`cut off: ${(e.textContent ?? '').trim().slice(0, 70)}`); else if (/auto|scroll/.test(ox)) out.push(`scrolls inside: ${e.className} by ${e.scrollWidth - e.clientWidth}px`); }
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) { const a = boxes[i]!, b = boxes[j]!; if (a.e === b.e) continue; const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top); if (w > 3 && h > 5) out.push(`over each other: ${a.t.slice(0, 40)} / ${b.t.slice(0, 40)}`); }
  return [...new Set(out)];
});
/** Opens a page and waits until it has drawn and gone quiet. */
export async function open(page: Page, path: string) { await page.goto(path); await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible(); await page.waitForLoadState('networkidle'); await expect(page.locator('.kit-skeleton-row:visible')).toHaveCount(0); }
