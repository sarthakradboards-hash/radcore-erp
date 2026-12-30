import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin') });
test('836 top row boxes', async ({ page }, info) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  for (const path of ['/sales/quick-bill', '/sales/invoices/new-items']) {
    await page.goto(path);
    await expect(page.locator('.bill-top input[type="date"]').first()).toBeVisible();
    await page.waitForTimeout(1500);
    const boxes = await page.locator('.bill-top').evaluate((top) => [...top.querySelectorAll<HTMLElement>('input:not([type="radio"]), select')].map((e) => {
      const r = e.getBoundingClientRect(), l = (e.closest('.kit-field')?.querySelector('label') as HTMLElement | null)?.getBoundingClientRect();
      return `${e.id || e.getAttribute('name')} top ${Math.round(r.top)} h ${Math.round(r.height)} label ${l === undefined ? '-' : `${Math.round(l.top)}/${Math.round(l.height)}`}`;
    }));
    console.log(`MEASURE ${info.project.name} ${path} ${JSON.stringify(boxes)}`);
  }
});
