// Test round only, never merged (RAD-277, #910): a reader scrolled down a long order keeps their place; line tables that appear later. Made-up data.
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
/** The table has turned (WebKit takes up to a second just after loading), and everything has come to rest. */
const turned = (p: Page) => expect.poll(async () => (await look(p)).r.every((t) => t.swipe <= 0 && (t.own > 768 || t.cards)), { timeout: 5000 }).toBe(true);
const quiet = async (p: Page) => { await p.waitForTimeout(400); await turned(p); };

test('910 a reader at the foot of a long order keeps their place', async ({ page }) => {
  await page.goto(`/sales/orders/${order}`); await expect(table(page)).toContainText('₹12,34,567.89', { timeout: 30_000 });
  for (const [w, h] of [[360, 640], [390, 640], [768, 640], [1024, 640], [1366, 400]] as const) {
    await page.setViewportSize({ width: w, height: h }); await quiet(page); await whole(page, `order ${w}`);
    for (const part of [1, 0.6]) {
      const at = await page.evaluate((x) => { window.scrollTo(0, Math.round((document.documentElement.scrollHeight - innerHeight) * x)); return new Promise<number>((d) => setTimeout(() => d(scrollY), 100)); }, part); expect(at).toBeGreaterThan(200);
      const y = () => page.evaluate(() => Math.round(scrollY)), seen: Record<string, number> = { at: Math.round(at) };
      // Read again on coming back to the window, with something changed, so that the page draws again.
      const note = `Changed ${randomUUID().slice(0, 4)}`; let reads = 0;
      await page.route(new RegExp(`/api/sales/orders/${order}`), async (r) => { const res = await r.fetch(); reads += 1; await r.fulfill({ response: res, json: { ...(await res.json()) as object, notes: note } }); });
      await expect.poll(async () => { await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange'))); return main(page).getByText(note).count(); }, { timeout: 20_000 }).toBeGreaterThan(0); await quiet(page); seen['re-read'] = await y(); await page.unrouteAll({ behavior: 'wait' });
      await page.evaluate(() => { [...document.querySelectorAll<HTMLElement>('#main button')].find((b) => b.textContent!.trim() === 'Confirm')!.click(); });
      await expect(page.getByRole('dialog').or(page.getByRole('alertdialog'))).toBeVisible(); await quiet(page); seen['dialog open'] = await y();
      await page.keyboard.press('Escape'); await expect(page.getByRole('dialog').or(page.getByRole('alertdialog'))).toHaveCount(0); await quiet(page); seen['dialog shut'] = await y();
      const body = await page.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.textContent?.slice(0, 20)}`);
      say(`place ${w} ${part}`, { ...seen, reads, body });
      expect(Math.abs(seen['re-read']! - at), `${w}: a re-read moved the page`).toBeLessThanOrEqual(2); expect(Math.abs(seen['dialog open']! - at), `${w}: a dialog moved the page`).toBeLessThanOrEqual(2);
      if (part === 1) { // The foot: a slightly smaller window, and back.
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await quiet(page); const foot = await y();
        await page.setViewportSize({ width: w, height: h - 40 }); await quiet(page); const low = await y(); await page.setViewportSize({ width: w, height: h }); await quiet(page); say(`foot ${w}`, { foot, low, back: await y() });
        expect(Math.abs((await y()) - foot), `${w}: a small resize moved the page`).toBeLessThanOrEqual(41); }
    }
  }
});

test('910 narrower and wider with the page open: one change each way, the same width the same look', async ({ page }) => {
  await page.goto(`/sales/orders/${order}`); await expect(table(page)).toContainText('₹12,34,567.89', { timeout: 30_000 });
  await page.evaluate(() => { const el = document.querySelector('#main .kit-table-stack')!; let was = el.classList.contains('kit-table-carded'); const w = window as unknown as { turns: string[] }; w.turns = []; const tick = () => { const now = el.classList.contains('kit-table-carded'); if (now !== was) w.turns.push(`${innerWidth}:${now ? 'cards' : 'table'}`); was = now; requestAnimationFrame(tick); }; tick(); });
  const down: Record<number, boolean> = {}, differs: number[] = [], widths = Array.from({ length: 53 }, (_, i) => 1600 - i * 16);
  for (const w of [...widths, ...[...widths].reverse()]) { await page.setViewportSize({ width: w, height: 800 }); await page.waitForTimeout(70); await turned(page); const l = await look(page); expect(l.r[0]!.swipe, `swipe at ${w}`).toBeLessThanOrEqual(0); if (w in down && down[w] !== l.r[0]!.cards) differs.push(w); down[w] ??= l.r[0]!.cards; }
  const turns = await page.evaluate(() => (window as unknown as { turns: string[] }).turns); say('turns', { turns, differs }); expect(turns.length).toBe(2); expect(differs).toEqual([]);
});

test('910 a table that appears later, and leaving and coming back', async ({ page }) => {
  for (const w of [1366, 1280, 1024, 768, 320]) {
    await page.setViewportSize({ width: w, height: 800 }); await page.goto('/accounts/expenses/approvals');
    const ask = btn(page, 'x').or(page.getByRole('button', { name: /^Review request \d+, by / })); await expect(ask.first()).toBeVisible({ timeout: 30_000 });
    for (let i = 0; i < await ask.count(); i += 1) { await ask.nth(i).click(); if (await main(page).getByText(`L/${u}`).first().waitFor({ timeout: 5_000 }).then(() => true, () => false)) break; }
    await expect(table(page)).toContainText('12,34,567.89'); await quiet(page); await whole(page, `approval ${w}`); if (w === 320) await expectAccessible(page);
    await page.goto(`/accounts/expenses/${expense}`); await expect(table(page)).toContainText('12,34,567.89', { timeout: 30_000 }); await quiet(page); await whole(page, `expense ${w}`);
    await page.goto(`/sales/orders/${order}`); await expect(table(page)).toContainText('₹12,34,567.89', { timeout: 30_000 }); await quiet(page); const before = await whole(page, `order ${w}`);
    await page.goto('/sales/orders'); await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible(); await page.goBack(); await expect(table(page)).toContainText('₹12,34,567.89', { timeout: 30_000 }); await quiet(page);
    expect((await whole(page, `order ${w} again`)).r, `${w}: as it was`).toEqual(before.r);
  }
});
