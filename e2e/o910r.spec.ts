// Test round only, never merged (RAD-277, #910): how long a table takes to turn after the window changes, and whether it stays wrong. Made-up data.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, call, enc, main, today } from './o3.ts';
import { apiSignIn, seedPerson, seedReadyFile, stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';
test.use({ storageState: stateFor('owner'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 300_000 });
const u = randomUUID().slice(0, 6).toUpperCase(); let order = '', expense = '', ITEM = `L scooter with a long name ${u}`;
const say = (what: string, v: unknown) => console.log(`O910 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
test.beforeAll(async ({ baseURL }) => {
  const api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `L setup ${u}` })).email); await openYearFor(today);
  const { id: categoryId } = await call<{ id: string }>(api, 'post', '/item-categories', { name: `L goods ${u}` });
  const { id: itemId } = await call<{ id: string }>(api, 'post', '/items', { sku: `L-${u}`, name: ITEM, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '30' });
  const { id: partyId } = await call<{ id: string }>(api, 'post', '/parties', { name: `L buyer ${u}`, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
  order = (await call<{ id: string }>(api, 'post', '/sales/orders', { partyId, businessDate: today, notes: null, lines: Array.from({ length: 30 }, (_, i) => ({ itemId, qty: String(i + 1), rate: '1234567.89', discountPercent: '0' })) })).id;
  const money = await call<{ items: { id: string; cash: boolean }[] }>(api, 'get', `/money-accounts?input=${enc({})}`), chart = await call<{ items: { id: string; type: string; controlKind: string }[] }>(api, 'get', `/accounts?input=${enc({})}`);
  const accountId = (await call<{ id: string }>(api, 'post', '/accounts', { name: `L cost ${u}`, parentId: chart.items.find((a) => a.type === 'expense' && a.controlKind === 'none')!.id })).id;
  const cat = (await call<{ id: string }>(api, 'post', '/expense-categories', { name: `L category ${u}`, credit: 'blocked', blockedClause: '(b)(i)', accountIds: [accountId] })).id;
  const line = (amount: string) => ({ categoryId: cat, accountId, description: 'Hall and stage for the launch', taxable: amount, gstRate: '0', cgst: '0', sgst: '0', igst: '0' });
  expense = (await call<{ id: string }>(api, 'post', '/expenses', { businessDate: today, supplierId: null, supplierInvoiceNumber: `L/${u}`, supplierInvoiceDate: today, supplierGstin: null, payFromAccountId: money.items.find((a) => a.cash)!.id, statedTotal: '1358024.67', fileId: await seedReadyFile('expense_bill'), notes: null, lines: [line('1234567.89'), line('123456.78')] })).id;
  expect((await call<{ status: string }>(api, 'post', `/expenses/${expense}/post`, { id: expense })).status).toBe('pending_approval'); await api.dispose();
});
const table = (p: Page) => main(p).locator('.kit-table-stack').first();
const look = (p: Page) => p.evaluate(() => { const r = [...document.querySelectorAll<HTMLElement>('#main .kit-table-stack')].map((t) => { const s = t.querySelector('.kit-table-scroll')!; return { own: t.clientWidth, cards: t.classList.contains('kit-table-carded'), swipe: s.scrollWidth - s.clientWidth }; }); return { r, page: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
const whole = async (p: Page, what: string) => { const l = await look(p); say(what, l); expect(l.r.length, what).toBeGreaterThan(0); expect(l.page, `${what}: page sideways`).toBeLessThanOrEqual(0); for (const t of l.r) { expect(t.swipe, `${what}: swiped`).toBeLessThanOrEqual(0); if (t.own <= 768) expect(t.cards, `${what}: cards when narrow`).toBe(true); } return l; };
const quiet = (p: Page) => p.waitForTimeout(400);

/** Every frame for up to `ms`: when the look was last wrong, in ms after the window took its new width, and how many frames were drawn. */
const settle = (p: Page, ms: number) => p.evaluate((max) => new Promise<{ turned: number | null; frames: number; end: string }>((done) => {
  const t = document.querySelector<HTMLElement>('#main .kit-table-stack')!, s = t.querySelector<HTMLElement>('.kit-table-scroll')!, from = performance.now(); let wrong = -1, frames = 0;
  const bad = () => s.scrollWidth > s.clientWidth + 1 || (t.clientWidth <= 768 && !t.classList.contains('kit-table-carded')); const raf = () => { frames += 1; requestAnimationFrame(raf); }; raf();
  const tick = setInterval(() => { const now = performance.now() - from; if (bad()) wrong = now; if (now > max) { clearInterval(tick); done({ turned: bad() ? null : Math.round(wrong + 1), frames, end: `${t.clientWidth} ${t.className} ${s.scrollWidth}/${s.clientWidth}` }); } }, 16); }), ms);
test('910r how soon it turns, and whether it stays wrong', async ({ page }) => {
  const stuck: string[] = [];
  for (const [name, wait] of [['at once', 0], ['after 300 ms', 300], ['after 3 s', 3000]] as const) for (let i = 0; i < 6; i += 1) { const w = [360, 768, 320][i % 3]!;
    await page.setViewportSize({ width: 1280, height: 720 }); await page.goto(`/sales/orders/${order}`); await expect(table(page)).toContainText('₹12,34,567.89', { timeout: 30_000 }); await page.waitForTimeout(wait);
    await page.setViewportSize({ width: w, height: 640 }); const r = await settle(page, 4000); say(`turn ${name} to ${w}`, r); if (r.turned === null) stuck.push(`${name} to ${w}: ${r.end}`);
    if (r.turned === null) { await page.mouse.move(100, 100); await page.waitForTimeout(500); say('  after a move of the mouse', await settle(page, 300)); }
    await page.setViewportSize({ width: 1440, height: 800 }); say(`  and back to 1440`, await settle(page, 1500)); }
  expect(stuck).toEqual([]);
});
