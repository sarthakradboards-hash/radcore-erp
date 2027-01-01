// RAD-277: text typed on a live page stays when the late answers come (the party and item reads are answered with made-up records).
import { listItems } from '@radcore/lib-stock/contract';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// Typing before React has the page is lost and is this spec's to work round; typing after it must never be.
for (const [path, label] of [['/sales/quotes/new', 'Item'], ['/sales/invoices/new-items', 'Customer']] as const) {
  test(`${path}: text typed once the page is live stays when the late answers come`, async ({ page }) => {
    const parties = [{ id: id(101), name: 'Made-up dealer 1', gstin: null }];
    await page.route(/\/api\/parties\/find/, (route) => route.fulfill({ json: { items: parties, next: null } }));
    const items = listItems.output.parse({ next: null, items: [{ id: id(1), name: 'Made-up battery 1', sku: 'MADE-UP-1', categoryId: id(900),
      hsn: '85076000', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, active: true, purchasePrice: null, weightKg: null, pictures: [] }] });
    await page.route(/\/api\/items(\?|$)/, (route) => route.fulfill({ json: items }));
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    await page.route(/\/api\//, async (route) => { if (!route.request().url().includes('/api/stock/location')) await held; await route.fallback(); });
    await page.goto(path);
    const box = page.getByRole('combobox', { name: label, exact: true });
    await expect.poll(() => box.evaluate((e) => Object.keys(e).some((k) => k.startsWith('__reactProps')))).toBe(true);
    await box.pressSequentially('made');
    release();
    await expect(page.getByRole('listbox').filter({ visible: true }).getByRole('option', { name: /^Made-up/ }).first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(box).toHaveValue('made');
  });
}
