// Test round only, never merged (RAD-277, #877): the audit trail in words, what stays hidden, and who may see it. Made-up data.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, seriousA11yIssues, test } from './fixtures.ts';
import { batchId, behind, ids, item, seed, sell } from './o250.ts';
import { call, main } from './o3.ts';
import { apiSignIn, changePerson, seedPerson, seedRole } from './people.ts';
test.use({ expectedStatuses: [403], actionTimeout: 20_000 });
const N = (what: string, v: unknown) => console.log(`V877 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const R = randomUUID().slice(0, 6).replace(/\d/g, 'x').toUpperCase(), PHONE = '9812345670', MAIL = `audit.${R.toLowerCase()}@example.com`;
let partyId = '', invoiceId = '', itemId = '';
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(240_000); await seed(browser, baseURL!); await seedRole('x_audit_only', 'E2E audit only', ['session:read', 'audit:read']); await seedRole('x_no_audit', 'E2E no audit', ['session:read', 'sales:read']);
  await behind(browser, baseURL!, async (r) => {
    itemId = item('plain').id;
    const res = await r.patch(`/api/items/${itemId}`, { headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT']}` }, data: { purchasePrice: '4321.75' } }); expect(res.status(), await res.text()).toBe(200);
    partyId = (await call<{ id: string }>(r, 'post', '/parties', { name: `Audit party ${R}`, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: PHONE, email: MAIL, addressLine1: '7 Audit Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id;
    invoiceId = (await sell(r, itemId, ids.store, await batchId(itemId, 'B1'), '1')).invoice.id;
  });
});
const as = async (page: Page, base: string, role: string) => { const a = await apiSignIn(base, (await seedPerson(role)).email); await changePerson(page, (await a.storageState()).cookies); await a.dispose(); };
const bodies = (page: Page) => { const seen: string[] = []; page.on('response', (r) => { if (/\/api\/admin\/(audit|security-events)\?/.test(r.url())) void r.text().then((x) => seen.push(x)).catch(() => undefined); }); return seen; };
const open = async (page: Page) => { await page.goto('/admin/audit'); await expect(main(page).getByRole('row').nth(1)).toBeVisible({ timeout: 20_000 }); await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined); };
const only = async (page: Page, table: string, id: string) => { const f = page.getByRole('form'); await f.getByLabel('Table', { exact: true }).fill(table); await f.getByLabel('Record id', { exact: true }).fill(id); await f.getByRole('button', { name: 'Show', exact: true }).click(); await expect(main(page).getByRole('row').filter({ hasText: id }).first()).toBeVisible(); await expect.poll(() => main(page).locator('tbody tr:visible').filter({ hasNotText: id }).count()).toBe(0); return main(page).getByRole('row').filter({ hasText: id }); };
/** Every pair on screen that still reads like the database. */
const scan = (page: Page) => page.evaluate(() => {
  const bad = new Set<string>(), odd = new Set<string>(), said = new Set<string>(); let pairs = 0;
  for (const d of document.querySelectorAll('#main .admin-changes > div')) { pairs += 1; const k = d.querySelector('dt')!.textContent!, v = d.querySelector('dd')!.textContent!; said.add(k);
    if (k.includes('_') || !/^[A-Z]/.test(k)) bad.add(`name “${k}”`); if (/\bnull\b|undefined|masked"|\[redacted\]|\[object|NaN|Invalid/.test(v)) bad.add(`${k}: ${v.slice(0, 60)}`);
    if (/^\d{4}-\d\d-\d\d|T\d\d:\d\d/.test(v)) bad.add(`date ${k}: ${v.slice(0, 40)}`); if (/^[a-z]+_[a-z_]+$|^[{[]/.test(v)) odd.add(`${k}: ${v.slice(0, 50)}`); }
  const what = [...document.querySelectorAll('#main tbody tr')].filter((r) => r.getClientRects().length > 0).map((r) => (r.querySelector('[data-col="what"]') ?? r.children[2])?.textContent?.replace(/ \S+$/, '') ?? ''); for (const w of what) if (w.includes('_')) bad.add(`table “${w}”`);
  const both = [...document.querySelectorAll('#main .admin-changes')].filter((l) => { const n = [...l.querySelectorAll('dt')].map((x) => x.textContent); return new Set(n).size !== n.length; }).map((l) => { const n = [...l.querySelectorAll('dt')].map((x) => x.textContent); return n.filter((x, i) => n.indexOf(x) !== i).join(); });
  return { rows: what.length, pairs, bad: [...bad], odd: [...odd].slice(0, 30), tables: [...new Set(what)], twice: [...new Set(both)], sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth };
});
test('877-1 with every right: names, prices, dates and blanks in words, over the whole trail', async ({ page, baseURL }) => {
  test.setTimeout(240_000); await as(page, baseURL!, 'admin'); await open(page);
  for (let i = 0; i < 8; i += 1) { const more = main(page).getByRole('button', { name: /show more/i }).filter({ visible: true }).first(); if (await more.count() === 0) break; const n = await main(page).locator('tbody tr').count(); await more.click(); await expect.poll(() => main(page).locator('tbody tr').count()).toBeGreaterThan(n); }
  const all = await scan(page); N('whole trail', all); expect(all.bad).toEqual([]); expect(all.pairs).toBeGreaterThan(200); expect(all.sideways).toBeLessThanOrEqual(0); expect.soft(all.twice).toEqual([]);
  const price = (await only(page, 'items', itemId)).filter({ hasText: 'Changed' }).first(); await expect(price).toContainText('Purchase price'); await expect(price).toContainText(/₹30\.00\s*→\s*₹4,321\.75/); N('item change', await price.innerText());
  const inv = (await only(page, 'invoices', invoiceId)).last(); N('invoice', (await inv.innerText()).replace(/\s+/g, ' ').slice(0, 1500)); await expect(inv).toContainText('Invoice'); await expect(inv).toContainText('₹105.00'); await expect(inv).toContainText('blank');
  const party = (await only(page, 'parties', partyId)).last(); N('party for admin', (await party.innerText()).replace(/\s+/g, ' ').slice(0, 1200));
  for (const width of [1366, 320]) { await page.setViewportSize({ width, height: 800 }); expect((await seriousA11yIssues(page)).map(String)).toEqual([]); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0); }
  await page.setViewportSize({ width: 1366, height: 800 }); await page.getByRole('tab', { name: 'Security events' }).click(); await expect(main(page).locator('tbody tr:visible').first()).toBeVisible(); await page.waitForTimeout(1500); const events = await scan(page); N('security', events); expect(events.bad).toEqual([]);
});
test('877-2 without the cost and contact rights: Hidden on screen and masked in the answer', async ({ page, baseURL }) => {
  const seen = bodies(page); await as(page, baseURL!, 'x_audit_only'); await open(page); const price = (await only(page, 'items', itemId)).filter({ hasText: 'Changed' }).first(); await expect(price.locator('dd').filter({ hasText: '→' }).first()).toContainText(/Hidden.*→.*Hidden/s); await expect(price).not.toContainText('4,321');
  const party = (await only(page, 'parties', partyId)).last(); N('party, no contact right', (await party.innerText()).replace(/\s+/g, ' ').slice(0, 1200)); await expect(party).toContainText('Hidden'); const text = await main(page).innerText(); expect(text).not.toContain(PHONE); expect(text).not.toContain(MAIL); expect(text).not.toMatch(/masked|redacted/);
  await page.waitForTimeout(500); expect(seen.length).toBeGreaterThan(2); const raw = seen.join('\n'); expect(/4321\.75/.test(raw), 'the price in the answer').toBe(false); expect(raw.includes(PHONE), 'the phone in the answer').toBe(false); expect(raw.toLowerCase().includes(MAIL), 'the email in the answer').toBe(false); N('how the answer says it', [...new Set(raw.match(/"purchase_price":\{[^}]*\}[^}]*\}/g) ?? [])].slice(0, 3));
  expect((await scan(page)).bad).toEqual([]); expect((await seriousA11yIssues(page)).map(String)).toEqual([]);
});
test('877-3 without the audit right: no menu entry, no rows, and the server refuses', async ({ page, baseURL }) => {
  const seen = bodies(page); await as(page, baseURL!, 'x_no_audit'); await page.goto('/'); await expect(main(page)).toBeVisible(); await expect(page.locator('a[href="/admin/audit"]')).toHaveCount(0);
  await page.goto('/admin/audit'); await expect(main(page)).toBeVisible(); await page.waitForLoadState('networkidle', { timeout: 6_000 }).catch(() => undefined); N('said', (await main(page).innerText()).slice(0, 500)); await expect(main(page).locator('.admin-changes')).toHaveCount(0); expect(await main(page).innerText()).not.toContain(itemId); expect(seen.join()).not.toContain('"changed"');
  for (const path of ['/api/admin/audit', '/api/admin/audit/tables', '/api/admin/security-events']) { const r = await page.request.get(`${path}?input=${encodeURIComponent(JSON.stringify(path.endsWith('tables') ? {} : { filter: { occurred: { from: '2026-12-01', to: '2026-12-31' } }, limit: 20 }))}`); expect(r.status(), path).toBe(403); }
});
