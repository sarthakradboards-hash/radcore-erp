// Test round only (#1132): the box with the cursor is never left under the bar at the foot, or under the head, on the three bill forms. Made-up data.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { add, customer, from, ids, item, seed } from './o250.ts';
import { btn, main } from './o3.ts';
import { stateFor } from './people.ts';
import { bothThemes, faults } from './rows.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 400_000 });
const engine = () => test.info().project.name, say = (what: string, v: unknown) => console.log(`O1132 ${engine()} ${what} => ${JSON.stringify(v)}`);
const shot = (page: Page, name: string) => page.screenshot({ path: `e2e/shots/o1132-${name}-${engine()}.png` });
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(400_000); await seed(browser, baseURL!); });
const ticket = async (page: Page) => { await from(page); await add(page, 'plain'); await add(page, 'delivery'); const s = await add(page, 'scooter'); await s.getByRole('checkbox').first().check(); };
const FORMS: [string, (page: Page) => Promise<void>][] = [
  ['quick bill', async (page) => { await page.goto(`/sales/quick-bill?party=${ids.buyer}`); await ticket(page); }],
  ['payment', async (page) => { await page.goto(`/sales/quick-bill?party=${ids.buyer}`); await from(page); await add(page, 'plain'); await btn(page, 'Go to payment').click(); for (let i = 0; i < 3; i++) await btn(page, 'Add cash').click(); }],
  ['New invoice', async (page) => { await page.goto('/sales/invoices/new-items'); await customer(page, 'Customer').catch(() => say('no Customer box', true)); await ticket(page); }],
  ['supplier bill', async (page) => { await page.goto('/purchases/bills/new'); const c = btn(page, 'Add a charge'); for (let i = 0; i < 3; i++) await c.click(); }],
];
/** The focused thing and how far it is under the bar or the head; null when it is in the bar, the head or a menu. */
const where = (page: Page) => page.evaluate(() => {
  const e = document.activeElement as HTMLElement | null, m = document.querySelector('#main'); if (e === null || !m?.contains(e) || e.closest('.kit-save-bar')) return null;
  const r = e.getBoundingClientRect(), bar = document.querySelector('.kit-save-bar')?.getBoundingClientRect(), head = document.querySelector('.shell-header')?.getBoundingClientRect().bottom ?? 0;
  const floor = bar && r.left < bar.right && r.right > bar.left ? Math.min(bar.top, innerHeight) : innerHeight;
  return { what: `${e.tagName} ${(e.getAttribute('name') ?? e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 30)}`, over: Math.round(r.bottom - floor), under: Math.round(head - r.top), tall: r.height > floor - head };
});
const frames = (page: Page, n: number) => page.evaluate((k) => new Promise<void>((done) => { const next = (i: number) => { if (i === 0) done(); else requestAnimationFrame(() => next(i - 1)); }; next(k); }), n);
for (const [name, open] of FORMS) test(`${name}: Tab forwards and back never leaves the cursor under the bar or the head, at four widths`, async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 }); await open(page); await page.waitForTimeout(800);
  for (const [width, height] of [[1366, 768], [1280, 720], [390, 844], [320, 640]] as const) {
    await page.setViewportSize({ width, height }); await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); scrollTo(0, 0); }); await page.waitForTimeout(250);
    const f = await faults(page); say(`${name} ${width}, page`, f); expect.soft(f, `${name} at ${width}`).toEqual([]); await shot(page, `${name.replace(' ', '-')}-${width}`);
    if (width === 1366 || width === 390) { await bothThemes(page); await page.evaluate(() => { document.documentElement.dataset['theme'] = 'dark'; }); await shot(page, `${name.replace(' ', '-')}-${width}-dark`); await page.evaluate(() => { document.documentElement.dataset['theme'] = 'light'; }); }
    for (const key of ['Tab', 'Shift+Tab']) {
      const bad: unknown[] = []; let stops = 0;
      await main(page).locator('input:visible, select:visible, button:visible').nth(key === 'Tab' ? 0 : -1).focus().catch(() => undefined);
      for (let i = 0; i < 70; i++) { await page.keyboard.press(key); await frames(page, 4); const w = await where(page); if (w === null) { if (stops > 0) break; continue; } stops++; if (!w.tall && (w.over > 1 || w.under > 1)) { if (bad.length === 0) await shot(page, `${name.replace(' ', '-')}-${width}-${key.replace('+', '')}-hidden`); bad.push(w); } }
      say(`${name} ${width}, ${key}`, { stops, bad }); expect.soft(bad, `${name} ${width} ${key}`).toEqual([]); expect.soft(stops, `${name} ${width} ${key}`).toBeGreaterThan(3);
    }
  }
});
test('put behind the bar on purpose: frame by frame, every box of a ticket on a small phone comes clear', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 }); await FORMS[0]![1](page); await page.waitForTimeout(800);
  const out = await page.evaluate(async () => {
    const frame = () => new Promise((d) => requestAnimationFrame(d)), res: { what: string; at: number[] }[] = [];
    for (const n of [...document.querySelectorAll<HTMLElement>('.bill-body input, .bill-body select')].filter((e) => e.checkVisibility() && e.getBoundingClientRect().width > 2)) {
      (document.activeElement as HTMLElement).blur(); await frame(); scrollBy(0, n.getBoundingClientRect().bottom - innerHeight + 4); await frame(); await frame();
      const over = () => Math.round((n.getBoundingClientRect().bottom - document.querySelector('.kit-save-bar')!.getBoundingClientRect().top) * 100) / 100, at: number[] = [over()];
      n.focus({ preventScroll: true }); at.push(over()); for (let i = 0; i < 5; i++) { await frame(); at.push(over()); } res.push({ what: n.getAttribute('name') ?? n.id, at });
    }
    return res;
  });
  for (const o of out) say(`frames, ${o.what} (before, at once, then each frame)`, o.at); expect(out.length).toBeGreaterThan(3); expect(out.some((o) => o.at[0]! > 1)).toBe(true); expect(out.filter((o) => o.at.slice(3).some((v) => v > 1))).toEqual([]);
});
test('a pressed button stays under the pointer, and figures arriving pull nobody back', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await FORMS[0]![1](page); const line = page.getByRole('group', { name: item('plain').name }), qty = line.getByLabel('Quantity');
  const x = line.getByRole('button', { name: /^Remove/ }); await x.evaluate((n) => { scrollBy(0, n.getBoundingClientRect().bottom - document.querySelector('.kit-save-bar')!.getBoundingClientRect().top + 12); }); await page.waitForTimeout(200); const at = (await x.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + 6); await page.mouse.down(); await frames(page, 5); const now = (await x.boundingBox())!; say('a pressed button moved by', now.y - at.y); await page.mouse.move(2, 200); await page.mouse.up(); expect(Math.abs(now.y - at.y)).toBeLessThanOrEqual(1);
  // The figures are held back, the person types and scrolls away, then they arrive.
  let answer = () => {}; const held = new Promise<void>((d) => { answer = d; }); await page.route('**/api/sales/quick-bills/preview**', async (r) => { await held; await r.continue(); });
  await qty.fill('7'); await page.waitForTimeout(700); await page.evaluate(() => { const b = document.activeElement!.getBoundingClientRect(); scrollBy(0, b.top > innerHeight ? 0 : b.bottom + 200); }); await page.waitForTimeout(300); const away = await qty.evaluate((n) => { const r = n.getBoundingClientRect(); return r.bottom < 0 || r.top > innerHeight; }), y = await page.evaluate(() => scrollY); answer(); await page.waitForTimeout(1500);
  say('scrolled away', { away, from: y, to: await page.evaluate(() => scrollY) }); if (away) expect(Math.abs((await page.evaluate(() => scrollY)) - y)).toBeLessThanOrEqual(1);
});
test('Skip to content by keyboard stays at the top of each form', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [name, open] of FORMS) { await open(page); await page.waitForTimeout(500); await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); scrollTo(0, 0); }); const skip = page.getByRole('link', { name: /^Skip to/ }).first(); await skip.focus(); await page.keyboard.press('Enter'); await frames(page, 6); await page.waitForTimeout(300);
    const at = await page.evaluate(() => ({ y: Math.round(scrollY), end: Math.round(document.documentElement.scrollHeight - innerHeight), on: document.activeElement?.id })); say(`${name}, Skip to content`, at); expect.soft(at.on, name).toBe('main'); expect.soft(at.y, name).toBeLessThan(200); expect.soft(at.end, name).toBeGreaterThan(200); }
});
