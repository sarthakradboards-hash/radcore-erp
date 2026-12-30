// NOT COMMITTED. RAD-277 (#839): the picker's highlight, late results of a box that was left, and Escape in a dialog.
import type { Locator, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { BUYER, customer, item, seed, u } from './o250.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000 });
const N = (k: string, v: unknown) => console.log('V839', test.info().project.name, k, '=>', JSON.stringify(v));
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!); });

const PLAIN = `OB plain ${u}`;
const shown = (p: Page) => p.locator('[cmdk-list]:not([hidden]) [cmdk-item]');
const lit = (p: Page) => p.locator('[cmdk-list]:not([hidden]) [cmdk-item][data-selected="true"]');
const line = (p: Page) => p.getByRole('group', { name: /^Line 1\b/ }).getByRole('combobox', { name: 'Item' });
const who = (p: Page) => p.getByRole('combobox', { name: 'Customer', exact: true });
const esc = (s: string) => new RegExp(s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'));
/** Exactly one row is highlighted, it is this one, and the box names it to a screen reader. */
async function onlyLit(p: Page, box: Locator, text: string) {
  await expect(lit(p)).toHaveCount(1); await expect(lit(p)).toContainText(text);
  await expect(box).toHaveAttribute('aria-activedescendant', (await lit(p).getAttribute('id'))!);
}
/** Counts each time the box takes the cursor from now on. */
const watch = (box: Locator) => box.evaluate((el) => { el.dataset['took'] = '0'; el.addEventListener('focus', () => { el.dataset['took'] = String(Number(el.dataset['took']) + 1); }); });
const took = (box: Locator) => box.getAttribute('data-took');

/* ---------- 1. the highlight ---------- */
for (const delay of [0, 60, 150]) test(`839-1 typing on to one match, ${delay} ms a key: highlighted, and Enter picks it`, async ({ page }) => {
  await page.goto('/sales/orders/new'); await customer(page, 'Customer'); const box = line(page);
  await box.focus(); await page.keyboard.type('OB ', { delay }); await expect.poll(() => shown(page).count()).toBeGreaterThan(2); await page.waitForTimeout(500);
  await expect(lit(page)).toHaveCount(1);
  await page.keyboard.type(PLAIN.slice(3), { delay }); await expect(shown(page).filter({ hasText: item('invoice').name })).toHaveCount(0); await onlyLit(page, box, PLAIN);
  await page.keyboard.press('Enter'); await expect(box).toHaveValue(esc(PLAIN)); await expect(shown(page)).toHaveCount(0);
  // The highlight moved by hand first, then the list narrowed to a match that wasn't it.
  await box.fill(''); await page.keyboard.type('OB ', { delay }); await expect.poll(() => shown(page).count()).toBeGreaterThan(2); await page.waitForTimeout(500);
  const top = await lit(page).innerText(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await expect(lit(page)).toHaveCount(1); expect(await lit(page).innerText()).not.toBe(top);
  await page.keyboard.type(PLAIN.slice(3), { delay }); await expect(shown(page).filter({ hasText: item('invoice').name })).toHaveCount(0); await onlyLit(page, box, PLAIN);
  // Cleared, and typed again.
  await box.fill(''); await expect(shown(page)).toHaveCount(0); await page.keyboard.type(PLAIN, { delay }); await expect(shown(page).filter({ hasText: PLAIN })).toHaveCount(1); await onlyLit(page, box, PLAIN);
  await page.keyboard.press('Enter'); await expect(box).toHaveValue(esc(PLAIN));
});
test('839-1 the arrows and the mouse still move the highlight, and what is highlighted is what Enter picks', async ({ page }) => {
  await page.goto('/sales/orders/new'); await customer(page, 'Customer'); const box = line(page);
  await box.focus(); await page.keyboard.type('OB '); await expect.poll(() => shown(page).count()).toBeGreaterThan(3); await page.waitForTimeout(500);
  await expect(shown(page).nth(0)).toHaveAttribute('data-selected', 'true'); await page.keyboard.press('ArrowDown'); await expect(shown(page).nth(1)).toHaveAttribute('data-selected', 'true'); await expect(lit(page)).toHaveCount(1);
  const at = await shown(page).nth(2).boundingBox(); await page.mouse.move(at!.x + 20, at!.y + 6); await page.mouse.move(at!.x + 24, at!.y + 9); await expect(shown(page).nth(2)).toHaveAttribute('data-selected', 'true'); await expect(lit(page)).toHaveCount(1);
  await page.waitForTimeout(1000); await expect(shown(page).nth(2)).toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('ArrowUp'); await expect(shown(page).nth(1)).toHaveAttribute('data-selected', 'true');
  const name = (await lit(page).locator('span').first().innerText()).trim(); await page.keyboard.press('Enter'); await expect(box).toHaveValue(name);
});
test('839-1 a box that can create: the match comes first, and with no match the first row is Create', async ({ page }) => {
  await page.goto('/sales/invoices/new-items'); const box = who(page); await expect(box).toBeEnabled();
  await box.focus(); await page.keyboard.type('OB '); await expect.poll(() => shown(page).count()).toBeGreaterThan(1); await page.waitForTimeout(500);
  await page.keyboard.type(BUYER.slice(3), { delay: 40 }); await expect(shown(page).first()).toContainText(BUYER); await expect(shown(page).last()).toContainText('Search more'); await onlyLit(page, box, BUYER);
  await page.keyboard.type(' nobody', { delay: 40 }); await expect(shown(page).first()).toContainText(/^Create/); await onlyLit(page, box, 'Create');
  // Back to the match: it takes the highlight from Create, and Enter creates nothing.
  let made = 0; page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/parties')) made += 1; });
  for (let i = 0; i < 7; i += 1) await page.keyboard.press('Backspace'); await expect(shown(page).first()).toContainText(BUYER); await expect(shown(page).last()).toContainText('Search more'); await onlyLit(page, box, BUYER);
  await page.keyboard.press('Enter'); await expect(box).toHaveValue(BUYER); expect(made).toBe(0);
});
/* ---------- 1b. Enter before the answer is in: the right one or nothing, never another ---------- */
const BOXES = [
  { name: 'order item', path: '/sales/orders/new', box: line, right: PLAIN, sku: `OBPLAIN-${u}` },
  { name: 'order customer', path: '/sales/orders/new', box: who, right: BUYER, sku: null },
  { name: 'invoice customer', path: '/sales/invoices/new-items', box: who, right: BUYER, sku: null },
  { name: 'purchase item', path: '/purchases/orders/new', box: line, right: PLAIN, sku: `OBPLAIN-${u}` },
] as const;
for (const b of BOXES) test(`839-1b ${b.name}: Enter while the search is out picks the right one or nothing`, async ({ page }) => {
  test.setTimeout(180_000);
  let slow = false; let made = 0; const sent: string[] = []; const seen: Record<string, unknown> = {};
  page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/(parties|items)$/.test(r.url())) made += 1; if (r.method() === 'POST' && !/\/find$/.test(r.url())) sent.push(new URL(r.url()).pathname); });
  await page.route('**/api/**', async (r) => { if (slow) await new Promise((d) => setTimeout(d, 1500)); await r.continue(); });
  const check = async (what: string, typed: string) => {
    const atOnce = await b.box(page).inputValue(); await page.waitForTimeout(2600); const then = await b.box(page).inputValue(); const rows = await shown(page).allInnerTexts();
    seen[what] = { atOnce, then, rows: rows.length }; expect.soft([typed, b.right], `${what}: right away`).toContain(atOnce); expect.soft([typed, b.right], `${what}: once the answer is in`).toContain(then); expect.soft(made, `${what}: nothing created`).toBe(0); expect.soft(new URL(page.url()).pathname).toBe(b.path);
    // Nothing was picked: the right one is on offer, and the next Enter takes it.
    if (then === typed && typed !== b.right) { await expect(lit(page)).toContainText(b.right); await page.keyboard.press('Enter'); await expect(b.box(page)).toHaveValue(b.right); }
  };
  const fresh = async () => { slow = false; await page.goto(b.path); await expect(b.box(page)).toBeEnabled(); await page.waitForTimeout(500); await b.box(page).focus(); };
  // An old list is on the screen, the rest is typed fast, and Enter comes before the answer.
  for (const delay of [0, 30]) { await fresh(); await page.keyboard.type('OB '); await expect.poll(() => shown(page).count()).toBeGreaterThan(0); await page.waitForTimeout(700); slow = true; await page.keyboard.type(b.right.slice(3), { delay }); await page.keyboard.press('Enter'); await check(`typed on, ${delay} ms a key`, b.right); }
  // The same after an arrow moved the highlight in the old list.
  await fresh(); await page.keyboard.type('OB '); await expect.poll(() => shown(page).count()).toBeGreaterThan(0); await page.waitForTimeout(700); await page.keyboard.press('ArrowDown'); slow = true; await page.keyboard.type(b.right.slice(3)); await page.keyboard.press('Enter'); await check('an arrow, then typed on', b.right);
  // Enter in the moment between the last key and the search going out, with the server at its usual speed.
  await fresh(); await page.keyboard.type('OB '); await expect.poll(() => shown(page).count()).toBeGreaterThan(0); await page.waitForTimeout(700); await page.keyboard.type(b.right.slice(3)); await page.keyboard.press('Enter'); await check('typed on, usual speed', b.right);
  // A scanner: every character and Enter at once, into an empty box, over an old list, and over a picked name.
  for (const code of b.sku === null ? [b.right] : [b.sku, b.right]) for (const wait of [false, true]) {
    await fresh(); slow = wait; await page.keyboard.type(`${code}\n`); await check(`scanned ${code === b.sku ? 'the SKU' : 'the name'}, empty box, slow ${wait}`, code);
    await fresh(); await page.keyboard.type('OB '); await expect.poll(() => shown(page).count()).toBeGreaterThan(0); await page.waitForTimeout(700); await b.box(page).selectText(); slow = wait; await page.keyboard.type(`${code}\n`); await check(`scanned ${code === b.sku ? 'the SKU' : 'the name'}, over an old list, slow ${wait}`, code);
  }
  N(`${b.name}, Enter during the search`, seen); N(`${b.name}, posted`, sent.filter((x) => !/find$/.test(x)));
});

test('839-1b offline: typed on and Enter picks nothing wrong, and the search comes back online', async ({ page, context, pageProblems }) => {
  await page.goto('/sales/orders/new'); await customer(page, 'Customer'); const box = line(page); await box.focus(); await page.keyboard.type('OB '); await expect.poll(() => shown(page).count()).toBeGreaterThan(2); await page.waitForTimeout(700);
  await context.setOffline(true); await page.waitForTimeout(500); await page.keyboard.type(PLAIN.slice(3)); await page.waitForTimeout(700); const rows = await shown(page).count(), on = await lit(page).allInnerTexts(); await page.keyboard.press('Enter'); await page.waitForTimeout(500); const got = await box.inputValue(); N('offline', { rows, lit: on, got });
  await context.setOffline(false); pageProblems.splice(0); expect([PLAIN]).toContain(got);
  await page.waitForTimeout(1500); await box.fill(''); await page.keyboard.type(PLAIN); await expect(shown(page).filter({ hasText: PLAIN })).toHaveCount(1); await onlyLit(page, box, PLAIN); await page.keyboard.press('Enter'); await expect(box).toHaveValue(PLAIN); pageProblems.splice(0);
});

/* ---------- 2. a box that was left ---------- */
for (const wait of [0, 400, 1500]) test(`839-2 the item box ${wait} ms after a customer was picked keeps the cursor and its list`, async ({ page }) => {
  await page.goto('/sales/orders/new'); await customer(page, 'Customer'); await watch(who(page)); await page.waitForTimeout(wait); const box = line(page);
  await box.click(); await page.keyboard.type(PLAIN, { delay: 40 }); await expect(shown(page).filter({ hasText: PLAIN })).toHaveCount(1); await page.waitForTimeout(1500);
  expect(await took(who(page))).toBe('0'); await expect(box).toBeFocused(); await expect(box).toHaveValue(PLAIN); await onlyLit(page, box, PLAIN); await page.keyboard.press('Enter'); await expect(box).toHaveValue(esc(PLAIN));
});
for (const how of ['Tab', 'click'] as const) test(`839-2 left by ${how} while its search is still out: nothing is taken back, and coming back works`, async ({ page }) => {
  await page.goto('/sales/orders/new'); await customer(page, 'Customer'); const c = who(page), box = line(page); let slow = false;
  await page.route('**/api/**', async (r) => { if (slow) await new Promise((d) => setTimeout(d, 1500)); await r.continue(); });
  const away = () => page.getByRole('heading', { level: 1 }).click(); // a box just picked in still has the cursor
  await away(); await watch(c); await c.focus(); slow = true; const out = page.waitForRequest(/\/api\/parties/); const late = page.waitForResponse(/\/api\/parties/); await page.keyboard.type('OB', { delay: 20 }); await out; slow = false;
  if (how === 'Tab') { await page.keyboard.press('Tab'); await expect(c).not.toBeFocused(); await box.focus(); } else await box.click();
  await page.keyboard.type(PLAIN, { delay: 30 }); await late; await expect(shown(page).filter({ hasText: PLAIN })).toHaveCount(1); await page.waitForTimeout(1200);
  expect(await took(c), 'only my own visit').toBe('1'); await expect(box).toBeFocused(); await onlyLit(page, box, PLAIN); await page.keyboard.press('Enter'); await expect(box).toHaveValue(esc(PLAIN)); await expect(c).toHaveValue(BUYER);
  // The other way round: the item box is the one left, and the customer box gets the fresh rows, not the old ones.
  await away(); await watch(box); await box.focus(); slow = true; const out2 = page.waitForRequest(/\/api\/.*item/i); await page.keyboard.type('OB', { delay: 20 }); await out2; slow = false;
  await c.click(); await page.keyboard.type(BUYER, { delay: 20 }); await expect(shown(page).first()).toContainText(BUYER); await page.waitForTimeout(1800);
  expect(await took(box)).toBe('1'); await expect(c).toBeFocused(); await onlyLit(page, c, BUYER); await page.keyboard.press('Enter'); await expect(c).toHaveValue(BUYER);
  await away(); await box.focus(); await page.keyboard.type(item('invoice').name, { delay: 20 }); await expect(shown(page).filter({ hasText: item('invoice').name })).toHaveCount(1); await expect(shown(page).filter({ hasText: PLAIN })).toHaveCount(0); await onlyLit(page, box, item('invoice').name);
  await page.keyboard.press('Enter'); await expect(box).toHaveValue(esc(item('invoice').name));
});
test('839-2 left with the list open and come back to: the old list is not shown until something is typed', async ({ page }) => {
  await page.goto('/sales/orders/new'); await customer(page, 'Customer'); const box = line(page);
  await box.focus(); await page.keyboard.type('OB '); await expect.poll(() => shown(page).count()).toBeGreaterThan(2);
  await page.getByRole('heading', { level: 1 }).click(); await expect(shown(page)).toHaveCount(0); await expect(box).toHaveAttribute('aria-expanded', 'false');
  await box.click(); N('come back to', { value: await box.inputValue(), rows: await shown(page).count() }); await page.keyboard.type(PLAIN); await expect(box).toHaveValue(PLAIN); await expect(shown(page).filter({ hasText: PLAIN })).toHaveCount(1); await onlyLit(page, box, PLAIN);
});

/* ---------- 3. Escape in a dialog ---------- */
for (const [size, viewport] of [['wide', { width: 1280, height: 800 }], ['320 px', { width: 320, height: 640 }]] as const) test.describe(size, () => {
  test.use({ viewport });
  test(`839-3 ${size}: Escape closes the list, keeps the form, and the next Escape closes the dialog`, async ({ page }) => {
    await page.goto('/admin/workshop'); const add = page.getByRole('button', { name: 'Add a model' }); await add.click(); const d = page.getByRole('dialog'); const box = d.getByRole('combobox', { name: 'Item' }); const warranty = d.getByLabel(/Warranty/); await warranty.fill('7');
    await box.focus(); await page.keyboard.type('OB '); await expect(shown(page).first()).toBeVisible(); await page.waitForTimeout(500);
    await page.keyboard.press('Escape'); await expect(shown(page)).toHaveCount(0); await page.waitForTimeout(500); await expect(d).toBeVisible(); await expect(box).toBeFocused(); await expect(box).toHaveAttribute('aria-expanded', 'false'); await expect(warranty).toHaveValue('7'); await expectAccessible(page);
    // Typed on: the list opens again, and a pick still works.
    await box.fill(PLAIN); await expect(shown(page).filter({ hasText: PLAIN })).toHaveCount(1); await onlyLit(page, box, PLAIN); await page.keyboard.press('Enter'); await expect(box).toHaveValue(esc(PLAIN)); await expect(warranty).toHaveValue('7'); await expect(d).toBeVisible();
    // Nothing found: Escape still closes only the list. Then the dialog, and the cursor goes back to its button.
    await box.fill(`zzz ${u}`); await expect(box).toHaveAttribute('aria-expanded', 'true'); await page.waitForTimeout(900); await page.keyboard.press('Escape'); await expect(box).toHaveAttribute('aria-expanded', 'false'); await expect(d).toBeVisible();
    await page.keyboard.press('Escape'); await expect(d).toBeHidden(); await expect(add).toBeFocused();
  });
  test(`839-3 ${size}: with no list open, one Escape closes the dialog from any box`, async ({ page }) => {
    await page.goto('/admin/workshop'); const add = page.getByRole('button', { name: 'Add a model' }); const d = page.getByRole('dialog');
    await add.click(); await d.getByLabel(/Warranty/).focus(); await page.keyboard.press('Escape'); await expect(d).toBeHidden();
    await add.click(); await d.getByRole('combobox', { name: 'Item' }).focus(); await page.keyboard.press('Escape'); await expect(d).toBeHidden();
    // The list was open, then its box was left: that Escape is the dialog's.
    await add.click(); await d.getByRole('combobox', { name: 'Item' }).focus(); await page.keyboard.type('OB '); await expect(shown(page).first()).toBeVisible(); await d.getByLabel(/Warranty/).focus(); await expect(shown(page)).toHaveCount(0); await page.keyboard.press('Escape'); await expect(d).toBeHidden();
  });
});
