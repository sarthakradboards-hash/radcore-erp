// Test round only (#1052): what a new payment is filled with, and the account list on phones. Made-up data.
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn } from './o3.ts';
import { add, customer, fact, from, item, seed, toPayment } from './o250.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 180_000 });
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!); });
const say = (what: string, v: unknown) => console.log(`O1052 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const pay = (p: Page, n: number) => p.getByRole('group', { name: new RegExp(`^Payment ${n}:`) });
const amount = (p: Page, n: number) => pay(p, n).getByLabel('Amount');
const invoice = async (p: Page) => { await p.goto('/sales/invoices/new-items'); await expect(btn(p, 'Save the invoice')).toBeVisible(); await customer(p, 'Customer'); await from(p); const line = await add(p, 'plain'); await expect(fact(p, 'Total')).toHaveText('₹105.00'); return line; };

for (const where of ['quick bill', 'new invoice']) for (const width of [1366, 390]) test(`1052 ${where} at ${width}: each new payment takes what is left at that moment`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 });
  if (where === 'quick bill') await toPayment(page); else await invoice(page);
  const got: Record<string, string> = {}, put = async (k: string, n: number) => { got[k] = await amount(page, n).inputValue(); };
  await btn(page, 'Add cash').click(); await put('first', 1);
  await amount(page, 1).fill('33.33'); await btn(page, 'Add UPI').click(); await put('after 33.33', 2);
  await amount(page, 2).fill('0.05'); await btn(page, 'Add card').click(); await put('after 0.05 more', 3);
  await btn(page, 'Add cash').click(); await put('all paid', 4);
  await amount(page, 3).fill(''); await btn(page, 'Add bank transfer').click(); await put('the third emptied', 5);
  await amount(page, 1).fill('500'); await btn(page, 'Add cash').click(); await put('paid too much', 6);
  say(`${where} ${width}`, got);
  expect(got).toEqual({ first: '105.00', 'after 33.33': '71.67', 'after 0.05 more': '71.62', 'all paid': '', 'the third emptied': '71.62', 'paid too much': '' });
});

test('1052 a payment is not filled from a total that no longer holds', async ({ page }) => {
  const line = await invoice(page), got: Record<string, string> = {};
  let slow = false; await page.route(/quick-bills\/preview/, async (r) => { if (slow) await new Promise((done) => setTimeout(done, 4000)); await r.continue().catch(() => undefined); });
  slow = true; await line.getByLabel('Rate before GST').fill('500.00'); await page.waitForTimeout(1200); // past the pause before the figures are asked again, before they answer
  await btn(page, 'Add cash').click(); got['rate now 500, figures not back'] = await amount(page, 1).inputValue(); got['total shown then'] = await page.locator('.bill-total').innerText();
  await expect(fact(page, 'Total')).toHaveText('₹525.00', { timeout: 15_000 }); got['the same box once they are'] = await amount(page, 1).inputValue(); got['left shown'] = await fact(page, 'Left unpaid').innerText();
  slow = false; await btn(page, `Remove ${item('plain').name}`).click(); await page.waitForTimeout(1500);
  await btn(page, 'Add cash').click(); got['no line at all'] = await amount(page, 2).inputValue(); got['total shown with no line'] = await page.locator('.bill-total').innerText();
  await page.screenshot({ path: 'e2e/shots/o1052-no-line.png', fullPage: true });
  say('stale', got);
  expect(got['rate now 500, figures not back']).toBe(''); expect(got['the same box once they are']).toBe('525.00'); expect(got['no line at all']).toBe('');
});

test('1052 the account list and the payment boxes on phones', async ({ page }) => {
  const found: string[] = [];
  for (const where of ['quick bill', 'new invoice']) {
    await page.setViewportSize({ width: 1366, height: 800 }); if (where === 'quick bill') await toPayment(page); else await invoice(page);
    for (const m of ['cash', 'UPI', 'bank transfer', 'card']) await btn(page, `Add ${m}`).click();
    for (const width of [320, 340, 352, 353, 360, 390, 768, 1366]) {
      await page.setViewportSize({ width, height: 740 }); await page.waitForTimeout(200);
      const r = await page.evaluate(() => { const out: string[] = [], lists: string[] = []; const over = document.documentElement.scrollWidth - document.documentElement.clientWidth; if (over > 0) out.push(`sideways ${over}`);
        for (const l of document.querySelectorAll<HTMLSelectElement>('.bill-pay select')) { const w = l.cloneNode(false) as HTMLSelectElement; const longest = [...l.options].toSorted((a, b) => b.text.length - a.text.length)[0]!; w.append(longest.cloneNode(true)); w.style.cssText = 'position:absolute;inline-size:max-content;max-inline-size:none'; l.parentElement!.append(w); const need = w.getBoundingClientRect().width, has = l.getBoundingClientRect().width; w.remove(); lists.push(`${longest.text}: needs ${Math.ceil(need)} has ${Math.round(has)}`); if (need > has + 1) out.push(`cut: ${longest.text} by ${Math.ceil(need - has)}`); }
        const parts = [...document.querySelectorAll<HTMLElement>('.bill-pay input, .bill-pay select, .bill-pay button')].filter((e) => e.checkVisibility()); for (const [i, e] of parts.entries()) { const q = e.getBoundingClientRect(), card = e.closest('.bill-pay')!.getBoundingClientRect(); if (q.right > card.right + 1 || q.left < card.left - 1) out.push(`${e.getAttribute('aria-label') ?? (e as HTMLInputElement).name} sticks out`); for (const o of parts.slice(i + 1)) { const s = o.getBoundingClientRect(); if (Math.min(q.right, s.right) - Math.max(q.left, s.left) > 1 && Math.min(q.bottom, s.bottom) - Math.max(q.top, s.top) > 1) out.push(`${(e as HTMLInputElement).name} over ${(o as HTMLInputElement).name}`); } } return { out, lists }; });
      say(`${where} ${width}`, r); found.push(...r.out.map((x) => `${where} ${width}: ${x}`));
      if (width === 320) { await expectAccessible(page); await page.screenshot({ path: `e2e/shots/o1052-${where.replace(' ', '-')}-320.png`, fullPage: true }); }
    }
  }
  expect(found).toEqual([]);
});
