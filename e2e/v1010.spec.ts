// Test round only, never merged (RAD-277): #1010, a rate less than a paisa under the list price is the list price, and a refusal says what was compared. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, seriousA11yIssues, test } from './fixtures.ts';
import { call, enc, seedSales, theme, today } from './o3.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';

test.describe.configure({ mode: 'serial' }); test.use({ actionTimeout: 15_000, expectedStatuses: [422] });
const N = (what: string, v: unknown) => console.log(`V1010 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
let said: string[] = []; test.beforeEach(({ pageProblems }) => { said = pageProblems; });
const shot = async (p: Page, name: string) => { const had = said.length; await p.waitForTimeout(150); await p.screenshot({ path: test.info().outputPath(name) }); await p.waitForTimeout(150); const mine = said.splice(had).filter((x) => !/inline/.test(x) || !/style-src|stylesheet/.test(x)); said.push(...mine); };
const SELL = ['session:read', 'sales:read', 'sales:write', 'parties:read', 'items:read', 'stock:read'];
let s: Awaited<ReturnType<typeof seedSales>>, priced: APIRequestContext, blind: APIRequestContext, pricedName = ''; const LIMIT = 'than your discount limit allows';
// `party`: OTHER is on a list that includes GST (1000.00 with 5%: 952.380952… before it), DEALER on one before GST (1000.00).
const draft = async (r: APIRequestContext, partyId: string, rate: string, discountPercent = '0') => (await call<{ id: string }>(r, 'post', '/sales/orders', { partyId, businessDate: today, notes: null, lines: [{ itemId: s.itemId, qty: '1', rate, discountPercent }] })).id;
const confirm = async (r: APIRequestContext, baseURL: string, id: string) => { const res = await r.post(`/api/sales/orders/${id}/confirm`, { headers: { origin: new URL(baseURL).origin, 'idempotency-key': randomUUID() }, data: { id } }), text = await res.text(); return { status: res.status(), text, issues: [...text.matchAll(/"message":"([^"]*)"/g)].map((m) => m[1]!) }; };
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(240_000); s = await seedSales(browser, baseURL!); const adm = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }), own = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }), r = adm.request, o = own.request;
  try {
    await call(r, 'put', `/parties/${s.otherId}/credit`, { id: s.otherId, creditDays: 30, creditLimit: '1000000.00', reason: 'E2E: terms' });
    const list = await call<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `With GST ${s.u}`, taxInclusive: true }); await call(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId: s.itemId, rate: '1000.00' }] }); await call(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    const request = (await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/price-list?input=${enc({ filter: {}, limit: 100 })}`)).items.find((p) => p.recordId === list.draftId)!.id; const { versionHash } = await call<{ versionHash: string }>(o, 'get', `/approvals/price-list/${request}?input=${enc({ id: request })}`); await call(o, 'post', `/approvals/price-list/${request}/decision`, { id: request, decision: 'approve', versionHash });
    await call(o, 'put', `/sales/party-price-lists/${s.otherId}`, { partyId: s.otherId, priceListId: list.id, reason: 'E2E: a list with GST in it' });
    await seedRole('x_sell_priced', 'E2E seller', [...SELL, 'prices:read']); await seedRole('x_sell_blind', 'E2E seller without prices', SELL); pricedName = `Seller ${s.u}`;
    priced = await apiSignIn(baseURL!, (await seedPerson('x_sell_priced', { name: pricedName })).email); blind = await apiSignIn(baseURL!, (await seedPerson('x_sell_blind')).email);
  } finally { await adm.close(); await own.close(); }
});
test.afterAll(async () => { await priced?.dispose(); await blind?.dispose(); });

test('1010-1 the paisa: under it goes through, from it on is refused, on a list with GST and on one without', async ({ baseURL }) => {
  test.setTimeout(120_000); const found: string[] = [];
  for (const [party, rate, off, goes] of [['with', '952.38', '0', true], ['with', '952.371', '0', true], ['with', '952.37', '0', false], ['with', '952.3709', '0', false], ['with', '960', '0', true], ['with', '1000', '4.77', false], ['without', '1000', '0', true], ['without', '999.9901', '0', true], ['without', '999.99', '0', false], ['without', '999', '0', false]] as const) {
    const id = await draft(priced, party === 'with' ? s.otherId : s.dealerId, rate, off), got = await confirm(priced, baseURL!, id), at = `${party} GST, ${rate} less ${off}%`; N(at, { status: got.status, says: got.issues });
    // The dealer has a bill past its credit days, so its orders are always stopped: there only the discount issue counts.
    if (party === 'without') { if (got.text.includes('over_discount') === goes) found.push(`${at}: ${got.text.slice(0, 300)}`); if (!goes && !/its list price of ₹1000(\.00)? before GST/.test(got.text)) found.push(`${at}: says ${got.issues.join(' | ')}`); continue; }
    if ((got.status === 200) !== goes) found.push(`${at}: ${got.status} ${got.text.slice(0, 300)}`); if (!goes && !(got.text.includes('over_discount') && got.text.includes(LIMIT) && got.text.includes(`Odoo part ${s.u}: ₹`))) found.push(`${at}: says ${got.issues.join(' | ')}`);
    const after = await call<{ status: string; number: string | null }>(priced, 'get', `/sales/orders/${id}?input=${enc({ id })}`); if ((after.status === 'confirmed') !== goes || (after.number !== null) !== goes) found.push(`${at}: left ${after.status} ${after.number}`);
  }
  expect(found).toEqual([]);
});

test('1010-2 typed on the order’s own form: 952.38 confirms, is kept as typed, and is delivered and billed with no approval', async ({ browser, baseURL }) => {
  test.setTimeout(150_000); const ctx = await browser.newContext({ storageState: await priced.storageState(), baseURL: baseURL! }), page = await ctx.newPage(), adm = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }), r = adm.request;
  try {
    const id = await draft(priced, s.otherId, '1000'); await page.goto(`/sales/orders/${id}/edit`); await page.getByLabel('Rate', { exact: true }).first().fill('952.38'); await page.getByRole('button', { name: 'Save the order' }).click(); await expect(page).toHaveURL(new RegExp(`/sales/orders/${id}$`));
    await page.getByRole('button', { name: 'Confirm', exact: true }).click(); await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page.getByRole('heading', { level: 1 })).toContainText(/SO|\d{5}/); await expect(page.getByText(/override was asked for/i)).toHaveCount(0);
    const so = await call<{ number: string; lines: { id: string; rate: string }[] }>(r, 'get', `/sales/orders/${id}?input=${enc({ id })}`); N('kept', so.lines[0]!.rate); expect(Number(so.lines[0]!.rate)).toBe(952.38);
    const places = await call<{ items: { id: string; name: string }[] }>(r, 'get', `/stock/locations?input=${enc({ filter: { search: `Odoo store ${s.u}` }, limit: 50 })}`).catch(() => call<{ items: { id: string; name: string }[] }>(r, 'get', `/stock/locations?input=${enc({ filter: {}, limit: 200 })}`)), locationId = places.items.find((p) => p.name === `Odoo store ${s.u}`)!.id;
    const batchId = (await call<{ batches: { batchId: string }[] }>(r, 'get', `/stock/on-hand?input=${enc({ itemId: s.itemId, locationId, limit: 50 })}`)).batches[0]!.batchId;
    const dn = await call<{ id: string }>(r, 'post', '/sales/deliveries', { orderId: id, locationId, businessDate: today, notes: null, lines: [{ orderLineId: so.lines[0]!.id, qty: '1', batches: [{ batchId, qty: '1' }], serials: [] }] }); await call(r, 'post', `/sales/deliveries/${dn.id}/post`, { id: dn.id });
    const line = (await call<{ lines: { id: string }[] }>(r, 'get', `/sales/deliveries/${dn.id}?input=${enc({ id: dn.id })}`)).lines[0]!.id, inv = await call<{ id: string }>(r, 'post', '/sales/invoices', { partyId: s.otherId, businessDate: today, notes: null, shipTo: null, lines: [{ deliveryLineId: line, qty: '1' }] }); N('billed', (await call<{ number: string }>(r, 'post', `/sales/invoices/${inv.id}/post`, { id: inv.id })).number);
  } finally { await ctx.close(); await adm.close(); }
});

test('1010-3 what a refused Confirm says, with and without the right to see prices, and what the approver reads', async ({ browser, baseURL }) => {
  test.setTimeout(240_000); const found: string[] = [];
  for (const [who, api] of [['priced', priced], ['blind', blind]] as const) {
    const id = await draft(api, s.otherId, '952.37'), ctx = await browser.newContext({ storageState: await api.storageState(), baseURL: baseURL! }), page = await ctx.newPage();
    try {
      await page.goto(`/sales/orders/${id}`); await page.getByRole('button', { name: 'Confirm', exact: true }).click(); const d = page.getByRole('dialog'); await d.getByRole('button', { name: 'Confirm' }).click(); await expect(d.getByRole('button', { name: 'Ask for an override' })).toBeVisible(); const words = await d.innerText(); N(`${who} reads`, words);
      if (!words.includes(`Odoo part ${s.u}: ₹952.37 is further below its list price`)) found.push(`${who}: the item and the rate are not named`); if (/952\.38/.test(words) !== (who === 'priced')) found.push(`${who}: list price ${who === 'priced' ? 'missing' : 'shown'}`);
      if (who === 'blind') { const raw = (await confirm(api, baseURL!, id)).text; if (/952\.38|₹1,?000/.test(raw)) found.push(`blind: the answer gives the list price away: ${raw.slice(0, 300)}`); }
      for (const width of [320, 768, 1366]) for (const to of ['light', 'dark'] as const) { await page.setViewportSize({ width, height: 800 }); await theme(page, to); await shot(page, `${who}-${width}-${to}.png`); const at = `${who} ${width} ${to}: `;
        found.push(...(await d.evaluate((el) => { const out: string[] = [], b = el.getBoundingClientRect(); if (b.left < -1 || b.right > innerWidth + 1) out.push('dialog off the side'); if (el.scrollWidth > el.clientWidth + 1) out.push('dialog swipes'); for (const e of el.querySelectorAll('p, li, button, a')) { const q = e.getBoundingClientRect(); if (e.checkVisibility() && q.width > 1 && q.right > b.right + 1) out.push(`past the edge: ${(e.textContent ?? '').slice(0, 40)}`); } return out; })).map((x) => at + x), ...(width === 768 ? [] : await seriousA11yIssues(page)).map((x) => at + String(x).slice(0, 200))); }
      await theme(page, 'light');
      if (who === 'priced') {
        await d.getByRole('button', { name: 'Ask for an override' }).click(); await expect(d).toHaveCount(0); const own = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }), op = await own.newPage();
        try { await op.goto('/sales/approvals'); await op.getByRole('row').filter({ hasText: pricedName }).getByRole('button').first().click(); const says = op.getByText('A line’s price is further below its list price than its sender’s discount limit allows'); await expect(says).toBeVisible(); for (const width of [320, 1366]) { await op.setViewportSize({ width, height: 800 }); await says.scrollIntoViewIfNeeded(); await op.screenshot({ path: test.info().outputPath(`approver-${width}.png`) }); const side = await op.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); if (side > 0) found.push(`approver ${width}: ${side}px sideways`); } } finally { await own.close(); }
      }
    } finally { await ctx.close(); }
  }
  expect(found).toEqual([]);
});
