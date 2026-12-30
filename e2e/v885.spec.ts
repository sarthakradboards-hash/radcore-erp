// Test round only, never merged (RAD-277, #885): a press before the picked document has loaded. Made-up data.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { btn, call, enc, focused, main, today } from './o3.ts';
import { batchId, behind, draftDelivery, ids, item, seed, sell, u } from './o250.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 20_000 });
const N = (what: string, v: unknown) => console.log(`V885 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
type Doc = { id: string; number: string };
const docs: Record<'po' | 'order' | 'delivery' | 'invoice', Doc[]> = { po: [], order: [], delivery: [], invoice: [] };
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(240_000); if (docs.po.length > 0) return; await seed(browser, baseURL!);
  await behind(browser, baseURL!, async (r, o) => {
    const plain = item('plain').id, b1 = await batchId(plain, 'B1'); const line = { itemId: plain, qty: '2', batch: b1 };
    const numbered = async (path: string, id: string): Promise<Doc> => ({ id, number: (await call<{ number: string }>(r, 'get', `${path}/${id}?input=${enc({ id })}`)).number });
    for (let i = 0; i < 2; i += 1) {
      const { id } = await call<{ id: string }>(r, 'post', '/purchasing/orders', { supplierId: ids.supplier, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId: plain, qty: '2.000', rate: '30.00' }] });
      const asked = await call<{ approvalId: string | null; versionHash: string | null }>(r, 'post', `/purchasing/orders/${id}/place`, {});
      if (asked.approvalId !== null) await call(o, 'post', `/approvals/purchase-order/${asked.approvalId}/decision`, { decision: 'approve', versionHash: asked.versionHash });
      docs.po.push(await numbered('/purchasing/orders', id));
      const { id: so } = await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: ids.buyer, businessDate: today, notes: null, lines: [{ itemId: plain, qty: '1', rate: '100.00', discountPercent: '0' }] });
      await call(r, 'post', `/sales/orders/${so}/confirm`, { id: so }); docs.order.push(await numbered('/sales/orders', so));
      const dn = await draftDelivery(r, [line]); await call(r, 'post', `/sales/deliveries/${dn}/post`, { id: dn }); docs.delivery.push(await numbered('/sales/deliveries', dn));
      docs.invoice.push((await sell(r, plain, ids.store, b1, '1')).invoice);
    }
  });
});
const KINDS = [
  { key: 'receipt', path: '/purchases/receipts/new', box: 'Purchase order', add: 'Bring in its lines', read: '/api/purchasing/orders/', of: 'po' },
  { key: 'delivery', path: '/sales/deliveries/new', box: 'Order', add: 'Add its lines', read: '/api/sales/orders/', of: 'order' },
  { key: 'return', path: '/sales/delivery-returns/new', box: 'Delivery', add: 'Add its lines', read: '/api/sales/deliveries/', of: 'delivery' },
  { key: 'credit note', path: '/sales/credit-notes/new', box: 'Invoice', add: 'Add its lines', read: '/api/sales/invoices/', of: 'invoice' },
  { key: 'bill', path: '/purchases/bills/new', box: 'Add the lines of a purchase order', add: 'Add its lines', read: '/api/purchasing/orders/', of: 'po' },
] as const;
type Kind = (typeof KINDS)[number];
const lines = (p: Page) => main(p).locator('legend').filter({ hasText: /^Line \d+/ });
const alerts = (p: Page) => main(p).getByRole('alert').filter({ hasText: /\S/, visible: true }).allInnerTexts();
async function open(p: Page, k: Kind) {
  await p.goto(k.path); await expect(main(p).locator('h1').first()).toBeVisible();
  if (k.key === 'credit note') await p.getByRole('radio', { name: 'Goods back' }).check();
  if (k.key === 'bill') { const s = p.getByRole('combobox', { name: 'Supplier', exact: true }); await s.fill(`OB supplier ${u}`); await p.getByRole('option').filter({ hasText: `OB supplier ${u}` }).first().click(); }
  await expect(btn(p, k.add)).toBeVisible();
}
async function pick(p: Page, k: Kind, n: string) { const b = p.getByRole('combobox', { name: k.box, exact: true }); await b.click(); await b.fill(n); await p.getByRole('option').filter({ hasText: n }).first().click(); }
/** Holds, refuses or lets through the reads of one document. */
async function gate(p: Page, k: Kind, id: string) {
  const g = { mode: 'open' as 'open' | 'held' | 'down', free: () => {}, reads: 0 }; let latch = new Promise<void>((r) => { g.free = r; });
  await p.route((url) => url.pathname === `${k.read}${id}`, async (route) => { g.reads += 1; if (g.mode === 'held') await latch; if (g.mode === 'down') return route.abort('aborted'); return route.continue(); });
  return Object.assign(g, { hold: () => { latch = new Promise<void>((r) => { g.free = r; }); g.mode = 'held'; } });
}
const settle = (p: Page) => p.waitForTimeout(600);
for (const k of KINDS) for (const [size, width, height] of [['1366', 1366, 768], ['320 px', 320, 640]] as const) test(`885 ${size} ${k.key}: early press, changed pick, failed read, nothing picked`, async ({ page }) => {
  test.setTimeout(180_000); await page.setViewportSize({ width, height }); const [a, b] = docs[k.of] as [Doc, Doc]; const wide = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const loading = main(page).getByRole('status').filter({ hasText: 'Loading…' }), first = main(page).getByText(/^Choose from “.*” first\.$/), failed = main(page).getByRole('alert').filter({ hasText: 'It could not be read.' }); const say = (what: string, v: unknown) => N(`${size} ${k.key}: ${what}`, v);
  await test.step('nothing picked', async () => { await open(page, k); const n = await lines(page).count(); await btn(page, k.add).click(); await expect(first).toBeVisible(); expect(await lines(page).count()).toBe(n); });
  // What one unhurried press adds: every other way must add the same, once.
  const base = await test.step('loaded first', async () => { await open(page, k); const n = await lines(page).count(); await pick(page, k, a.number); await page.waitForLoadState('networkidle'); await settle(page); await btn(page, k.add).click(); await expect.poll(() => lines(page).count()).toBeGreaterThan(n); await settle(page); say('focus after an unhurried press', await focused(page)); return { before: n, after: await lines(page).count() }; });
  say('lines', base);
  for (const how of ['one click', 'Enter twice'] as const) await test.step(`held, ${how}`, async () => {
    await open(page, k); const g = await gate(page, k, a.id); g.hold(); await pick(page, k, a.number);
    if (how === 'one click') await btn(page, k.add).click(); else { await btn(page, k.add).focus(); await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); }
    await expect(loading).toBeVisible(); await expect(first).toHaveCount(0); expect(await lines(page).count()).toBe(base.before); expect(await alerts(page)).toEqual([]); expect(await wide()).toBeLessThanOrEqual(0);
    g.mode = 'open'; g.free(); await expect.poll(() => lines(page).count()).toBe(base.after); await settle(page); expect(await lines(page).count()).toBe(base.after); await expect(loading).toHaveCount(0); expect(await alerts(page)).toEqual([]);
    say(`focus after ${how}`, await focused(page)); await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
  await test.step('another picked while the first is awaited', async () => {
    await open(page, k); const g = await gate(page, k, a.id); g.hold(); await pick(page, k, a.number); await btn(page, k.add).click(); await expect(loading).toBeVisible();
    await pick(page, k, b.number); g.mode = 'open'; g.free(); await page.waitForTimeout(1500); expect(await lines(page).count()).toBe(base.before); await expect(loading).toHaveCount(0); expect(await alerts(page)).toEqual([]);
    await btn(page, k.add).click(); await expect.poll(() => lines(page).count()).toBe(base.after); if (k.key !== 'credit note' && k.key !== 'bill') await expect(main(page)).toContainText(b.number); await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
  await test.step('pressed, then the read fails, then Try again by keyboard', async () => {
    await open(page, k); const g = await gate(page, k, a.id); g.hold(); await pick(page, k, a.number); await btn(page, k.add).click(); g.mode = 'down'; g.free();
    await expect(failed).toBeVisible({ timeout: 25_000 }); await expect(loading).toHaveCount(0); await expect(first).toHaveCount(0); expect(await lines(page).count()).toBe(base.before); expect(await wide()).toBeLessThanOrEqual(0); say('said when it fails', await alerts(page));
    await btn(page, k.add).click(); await settle(page); await expect(failed).toBeVisible(); await expect(first).toHaveCount(0); expect(await lines(page).count()).toBe(base.before);
    const again = btn(page, 'Try again'); await again.focus(); await page.keyboard.press('Enter'); await expect(loading).toBeVisible(); say('focus while Try again reads', await focused(page));
    // It fails once more: said again, nothing added, no press left waiting.
    await expect(failed).toBeVisible({ timeout: 25_000 }); await expect(loading).toHaveCount(0); expect(await lines(page).count()).toBe(base.before);
    g.hold(); await again.focus(); await page.keyboard.press('Enter'); await expect(failed).toHaveCount(0); expect(await focused(page)).toBe(`BUTTON:${k.add}`); g.mode = 'open'; g.free();
    await expect.poll(() => lines(page).count()).toBe(base.after); await settle(page); expect(await lines(page).count()).toBe(base.after); expect(await alerts(page)).toEqual([]); say('focus after Try again brought them in', await focused(page)); await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
});
for (const presses of [0, 1, 2]) test(`885 a receipt opened from its order, ${presses} early presses: one set of lines`, async ({ page }) => {
  const k = KINDS[0], a = docs.po[0]!; const g = await gate(page, k, a.id); g.hold(); await page.goto(`${k.path}?orderId=${a.id}`); await expect(btn(page, k.add)).toBeVisible();
  for (let i = 0; i < presses; i += 1) await btn(page, k.add).click(); g.mode = 'open'; g.free(); await expect.poll(() => lines(page).count()).toBe(1); await page.waitForTimeout(1000); expect(await lines(page).count()).toBe(1); await expect(main(page)).toContainText(a.number); expect(await alerts(page)).toEqual([]); N(`preset, ${presses} presses: focus`, await focused(page));
});
