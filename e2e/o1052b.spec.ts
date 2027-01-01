// Test round only (#1052 again): the amount a payment is filled with while the bill's total is being worked out, and after it changes. Made-up data.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { btn } from './o3.ts';
import { add, customer, fact, from, seed, toPayment } from './o250.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 180_000 });
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!); });
const say = (what: string, v: unknown) => console.log(`O1052b ${what} => ${JSON.stringify(v)}`);
const pay = (p: Page, n: number) => p.getByRole('group', { name: new RegExp(`^Payment ${n}:`) }), amount = (p: Page, n: number) => pay(p, n).getByLabel('Amount');
const total = (p: Page) => p.locator('.bill-total'), foot = async (p: Page) => (await total(p).locator('..').innerText()).replace(/\s+/g, ' ');
const quick = (where: string) => where === 'quick bill';
const open = async (p: Page, where: string) => { if (quick(where)) return toPayment(p); await p.goto('/sales/invoices/new-items'); await expect(btn(p, 'Save the invoice')).toBeVisible(); await customer(p, 'Customer'); await from(p); await add(p, 'plain'); await expect(fact(p, 'Total')).toHaveText('₹105.00'); };
/** Changes the line's rate, on the items step for a quick bill, and comes back to the payments. */
const rate = async (p: Page, where: string, value: string) => { if (quick(where)) await btn(p, 'Back to the items').click(); await p.getByLabel('Rate before GST').fill(value); if (quick(where)) await btn(p, 'Go to payment').click(); };
/** Holds the answer to what the bill comes to until told. */
async function hold(p: Page) { let go = () => {}; const held = new Promise<void>((done) => { go = done; }); await p.route('**/api/sales/quick-bills/preview**', async (r) => { await held; await r.continue().catch(() => undefined); }); return async () => { go(); await p.unroute('**/api/sales/quick-bills/preview**', undefined); }; }
const clear = async (p: Page) => { while (await p.getByRole('button', { name: /^Remove payment/ }).count() > 0) await p.getByRole('button', { name: /^Remove payment/ }).first().click(); };

for (const where of ['quick bill', 'new invoice']) test(`1052b ${where}: added before the total is back, and the bill changed after`, async ({ page }) => {
  await open(page, where); const got: Record<string, unknown> = {};
  let go = await hold(page); await rate(page, where, '2000.00'); await expect(total(page)).toContainText('—'); await btn(page, 'Add cash').click(); await expect(amount(page, 1)).toHaveValue(''); await page.waitForTimeout(1500); await expect(amount(page, 1)).toHaveValue(''); await go(); await expect(amount(page, 1)).toHaveValue('2100.00');
  // Commas: what is typed counts, and the next one takes the rest at once.
  await amount(page, 1).fill('1,000'); await btn(page, 'Add cash').click(); got['after 1,000 of 2,100'] = await amount(page, 2).inputValue(); await expect(amount(page, 2)).toHaveValue('1100.00'); await expect(total(page).locator('..')).toContainText('2,100.00'); await page.waitForTimeout(1500); got['foot'] = await foot(page);
  await amount(page, 1).fill('1,50'); await btn(page, 'Add cash').click(); got['after 1,50, a comma out of place'] = await amount(page, 3).inputValue();
  // The bill changed after the amounts were in: they stay as they are, and the screen says what they come to.
  await clear(page); await btn(page, 'Add cash').click(); await expect(amount(page, 1)).toHaveValue('2100.00'); await rate(page, where, '500.00'); await expect(total(page)).toContainText('525.00'); await page.waitForTimeout(1200); got['filled 2,100, the bill now 525'] = [await amount(page, 1).inputValue(), await foot(page)];
  await amount(page, 1).fill('200'); await rate(page, where, '1000.00'); await expect(total(page)).toContainText('1,050.00'); await expect(amount(page, 1)).toHaveValue('200'); await btn(page, 'Add cash').click(); await expect(amount(page, 2)).toHaveValue('850.00');
  say(`${where}, so far`, got);
  // Typed while waiting: kept. Two added while waiting; one added and taken off; one added, then nothing left.
  await clear(page); go = await hold(page); await rate(page, where, '120.00'); await expect(total(page)).toContainText('—'); await btn(page, 'Add cash').click(); await amount(page, 1).pressSequentially('50'); await go(); await expect(total(page)).toContainText('126.00'); await page.waitForTimeout(600); await expect(amount(page, 1)).toHaveValue('50');
  await clear(page); go = await hold(page); await rate(page, where, '200.00'); await expect(total(page)).toContainText('—'); await btn(page, 'Add cash').click(); await btn(page, 'Add UPI').click(); await go(); await expect(total(page)).toContainText('210.00'); await page.waitForTimeout(600); const two = [await amount(page, 1).inputValue(), await amount(page, 2).inputValue()]; got['two added while waiting'] = two; expect(['|210.00', '210.00|']).toContain(two.join('|'));
  await clear(page); go = await hold(page); await rate(page, where, '300.00'); await expect(total(page)).toContainText('—'); await btn(page, 'Add cash').click(); await clear(page); await go(); await expect(total(page)).toContainText('315.00'); await page.waitForTimeout(600); await expect(pay(page, 1)).toHaveCount(0); await btn(page, 'Add cash').click(); await expect(amount(page, 1)).toHaveValue('315.00');
  await clear(page); await btn(page, 'Add cash').click(); await amount(page, 1).fill('600'); go = await hold(page); await rate(page, where, '400.00'); await expect(total(page)).toContainText('—'); await btn(page, 'Add cash').click(); await go(); await expect(total(page)).toContainText('420.00'); await page.waitForTimeout(600); await expect(amount(page, 2)).toHaveValue(''); got['more paid than the bill'] = await foot(page);
  say(where, got);
});
test('1052b a bill saved with a typed comma takes exactly what was paid', async ({ page }) => {
  await toPayment(page); const go = await hold(page); await rate(page, 'quick bill', '2000.00'); await btn(page, 'Add cash').click(); await go(); await expect(amount(page, 1)).toHaveValue('2100.00'); await amount(page, 1).fill('1,000'); await btn(page, 'Add cash').click(); await expect(amount(page, 2)).toHaveValue('1100.00');
  await btn(page, 'Validate').click(); await expect(page.getByRole('heading', { name: /^Bill / })).toBeVisible({ timeout: 30_000 }); const text = (await page.locator('#main').innerText()).replace(/\s+/g, ' '); say('saved', text); expect(text).toContain('₹2,100.00'); await expect(fact(page, 'Paid')).toHaveText('₹2,100.00'); await expect(fact(page, 'Left unpaid')).toHaveText('₹0.00');
});
