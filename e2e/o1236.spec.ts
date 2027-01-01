// Test round only (#1236): Approve waits for the lines on sales overrides and stock approvals. Made-up data.
import type { APIRequestContext, Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { batchId, behind, draftDelivery, ids, item, seed } from './o250.ts';
import { apiSignIn, changePerson, seedPerson, seedRole, stateFor } from './people.ts';
import { call, main } from './o3.ts';
import { bothThemes, faults } from './rows.ts';
test.use({ storageState: stateFor('owner'), actionTimeout: 15_000, expectedStatuses: [403, 500] });
test.describe.configure({ timeout: 300_000 });
const engine = () => test.info().project.name, say = (what: string, v: unknown) => console.log(`O1236 ${engine()} ${what} => ${JSON.stringify(v)}`), today = indiaDate(new Date()), u = randomUUID().slice(0, 6).toUpperCase();
const shot = async (page: Page, name: string) => { if (engine() !== 'webkit') await page.screenshot({ path: `e2e/shots/o1236-${name}-${engine()}.png` }); };
const limit = (r: APIRequestContext, creditLimit: string) => call(r, 'put', `/parties/${ids.buyer}/credit`, { id: ids.buyer, creditDays: 30, creditLimit, reason: 'E2E: terms' });
type Kind = 'order' | 'delivery' | 'count' | 'adjustment';
const api: Record<Kind, string> = { order: 'sales/orders', delivery: 'sales/deliveries', count: 'stock/counts', adjustment: 'stock/adjustments' };
const line = () => ({ itemId: item('plain').id, qty: '2', batches: [] as { batchId: string; qty: string }[], serials: [] });
/** A document of the kind, its approval asked by the admin. */
async function ask(r: APIRequestContext, kind: Kind) {
  const batch = await batchId(item('plain').id, 'B1');
  // The limit stays at 1.00 while the request waits: raising it would change what was asked.
  await limit(r, '1000000.00');
  const id = kind === 'order' ? (await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: ids.buyer, businessDate: today, notes: null, lines: [{ itemId: item('plain').id, qty: '2', rate: '100.00', discountPercent: '0' }] })).id
    : kind === 'delivery' ? await draftDelivery(r, [{ itemId: item('plain').id, qty: '2', batch }])
      : kind === 'count' ? (await call<{ id: string }>(r, 'post', '/stock/counts', { locationId: ids.store, countedAt: new Date(Date.now() - 1000).toISOString(), businessDate: today, reason: `Count ${u}`, lines: [{ itemId: item('plain').id, batchId: batch, qty: '5', serials: [] }] })).id
        : (await call<{ id: string }>(r, 'post', '/stock/adjustments', { locationId: ids.store, businessDate: today, reason: `Adjust ${u}`, lines: [{ ...line(), batches: [{ batchId: batch, qty: '2' }], direction: 'out', condition: null }] })).id;
  const sales = kind === 'order' || kind === 'delivery'; if (sales) await limit(r, '1.00');
  await call(r, 'post', `/${api[kind]}/${id}/${sales ? 'override' : 'approval'}`, { id }); return id;
}
let blind: Awaited<ReturnType<APIRequestContext['storageState']>>;
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(500_000); await seed(browser, baseURL!); await seedRole('appr_doc_blind', 'E2E decides, reads no documents', ['session:read', 'sales:override', 'stock:approve']);
  const b = await apiSignIn(baseURL!, (await seedPerson('appr_doc_blind')).email); blind = await b.storageState(); await b.dispose();
});
const words: Record<Kind, RegExp> = { order: /^Review: .*order/i, delivery: /^Review: .*deliver/i, count: /^Review: .*count/i, adjustment: /^Review: .*adjust/i };

for (const kind of ['order', 'delivery', 'count', 'adjustment'] as const) test(`${kind}: no Approve while the lines load, or after a failed read; then it approves`, async ({ page, browser, baseURL }) => {
  const id = await behind(browser, baseURL!, (r) => ask(r, kind)), panel = page.locator('.approvals-panel'), yes = panel.getByRole('button', { name: /^Approve/ }), no = panel.getByRole('button', { name: 'Reject', exact: true });
  let mode: 'hold' | 'fail' | 'pass' = 'hold', reads = 0; const held: (() => void)[] = [];
  await page.route((x) => x.pathname === `/api/${api[kind]}/${id}`, async (r) => { reads++; if (mode === 'hold') await new Promise<void>((go) => held.push(go)); if (mode === 'fail') return r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal', message: 'Down', requestId: 'e2e' }) }); return r.continue(); });
  await page.goto('/approvals'); const open = page.getByRole('button', { name: words[kind] }); await expect(open.first()).toBeVisible({ timeout: 30_000 }); say(`${kind} buttons`, await open.evaluateAll((b) => b.map((e) => e.getAttribute('aria-label')))); await open.first().click();
  // Held for two seconds: Reject is there, Approve is not, at any moment.
  await expect(no).toBeVisible(); const seen: number[] = []; for (let i = 0; i < 20; i++) { seen.push(await yes.count()); await page.waitForTimeout(100); } say(`${kind} while loading`, { approve: Math.max(...seen), reads, text: (await panel.innerText()).slice(0, 300) }); expect(Math.max(...seen)).toBe(0); await shot(page, `${kind}-loading`);
  mode = 'pass'; held.splice(0).forEach((go) => go()); await expect(yes).toBeVisible(); say(`${kind} once read`, { reads, text: (await panel.innerText()).slice(0, 500) }); await expect(panel).toContainText(item('plain').name);
  for (const width of [1366, 320]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(200); const f = await faults(page), side = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); say(`${kind} ${width}`, { f, side }); expect.soft(f).toEqual([]); expect.soft(side).toBeLessThanOrEqual(0); await yes.scrollIntoViewIfNeeded(); await shot(page, `${kind}-${width}`); } await page.setViewportSize({ width: 1366, height: 800 }); await bothThemes(page);
  // A re-read that fails takes Approve away and the keyboard goes to the heading.
  await yes.focus(); mode = 'fail'; await page.evaluate(() => { for (const state of ['hidden', 'visible']) { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state }); document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); } });
  await expect(yes).toHaveCount(0, { timeout: 30_000 }); await expect(no).toBeVisible(); await expect.poll(() => page.evaluate(() => /^H[23]$/.test(document.activeElement?.tagName ?? ''))).toBe(true); say(`${kind} after a failed read`, (await panel.innerText()).slice(0, 400)); await shot(page, `${kind}-failed`);
  mode = 'pass'; await panel.getByRole('button', { name: 'Try again' }).first().click(); await expect(yes).toBeVisible(); await yes.click(); const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog')); await dialog.getByRole('button', { name: /^Approve/ }).click(); await expect(dialog).toHaveCount(0); await expect(page.getByText(/^Approved/).first()).toBeAttached(); const again = page.waitForResponse((r) => /\/api\/approvals\//.test(r.url())); await page.goto('/approvals'); await again; await page.waitForTimeout(1500); await expect(open).toHaveCount(0); const now = await behind(browser, baseURL!, (r) => call<{ status: string; approval?: string }>(r, 'get', `/${api[kind]}/${id}?input=${encodeURIComponent(JSON.stringify({ id }))}`)); say(`${kind} after the yes`, { status: now.status, approval: now.approval });
});

for (const kind of ['order', 'adjustment'] as const) test(`${kind}: someone who may not read the document can only reject it`, async ({ page, browser, baseURL }) => {
  await behind(browser, baseURL!, (r) => ask(r, kind)); await changePerson(page, blind.cookies); const panel = page.locator('.approvals-panel');
  await page.goto('/approvals'); await page.getByRole('button', { name: words[kind] }).first().click(); const no = panel.getByRole('button', { name: 'Reject', exact: true }); await expect(no).toBeVisible(); await page.waitForTimeout(1500); say(`${kind}, may not read`, (await panel.innerText()).slice(0, 400)); await expect(panel.getByRole('button', { name: /^Approve/ })).toHaveCount(0); await shot(page, `${kind}-may-not-read`);
  await no.click(); const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog')); await dialog.getByRole('textbox').fill('Not now'); await dialog.getByRole('button', { name: 'Reject', exact: true }).click(); await expect(dialog).toHaveCount(0); await page.goto('/approvals'); await page.waitForTimeout(2000); await expect(page.getByRole('button', { name: words[kind] })).toHaveCount(0); say(`${kind} rejected`, (await main(page).innerText()).slice(0, 200));
});
