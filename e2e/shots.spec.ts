import { expect, test } from './fixtures.ts';
import { btn } from './o3.ts';
import { add, customer, from, seed } from './o250.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 280_000 });
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!); });
test('836 final screens', async ({ page }, info) => {
  page.on('dialog', (d) => void d.accept());
  for (const [w, h] of [[320, 640], [390, 844], [1100, 800], [1366, 768]] as const) {
    await page.setViewportSize({ width: w, height: h });
    const shot = async (n: string) => { await page.waitForTimeout(1500); await page.screenshot({ path: `e2e/pictures/836-${info.project.name}-${w}-${n}.png` }); };
    await page.goto('/sales/quick-bill'); await from(page); const l = await add(page, 'delivery'); await l.locator('.bill-pick input').first().fill('1'); await l.getByLabel('Rate before GST').fill('1234567.89'); await shot('1-items');
    await l.getByLabel('Rate before GST').fill('100.00'); await btn(page, 'Go to payment').click(); await btn(page, 'Add cash').click(); await btn(page, 'Add UPI').click(); await shot('2-payment');
    await page.goto('/sales/invoices/new-items'); await customer(page, 'Customer'); await from(page); const n = await add(page, 'delivery'); await n.locator('.bill-pick input').first().fill('1'); await shot('3-invoice'); await btn(page, 'Add cash').click(); await shot('4-invoice-cash');
    await expect(page.locator('.kit-save-bar')).toBeVisible();
  }
});
