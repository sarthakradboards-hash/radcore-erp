// RAD-277: what every page shares: the top bar's rows, the title's size, a filter's button and a month box's hint.
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin'), viewport: { width: 1366, height: 768 } });

test('the long menus keep to two rows at 1265, 1280 and 1300', async ({ page }) => {
  // 1265 is a 1280 px screen less a scrollbar.
  for (const width of [1265, 1280, 1300]) for (const path of ['/accounts/to-pay', '/accounts/gst/gstr1', '/hr/payroll', '/sales/quotes', '/stock/transfers']) {
    await page.setViewportSize({ width, height: 720 });
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // Two rows of 44 px targets; a third makes it 132 and more.
    expect((await page.locator('.shell-header').boundingBox())!.height, `${path} at ${width}`).toBeLessThan(110);
  }
});

test('the open GST page takes no more rows in the top bar, and its title, button and month hint are right', async ({ page }) => {
  const bar = async (path: string) => {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCSS('font-size', '24px');
    return (await page.locator('.shell-header').boundingBox())!.height;
  };
  const elsewhere = await bar('/accounts/journal');
  expect(await bar('/accounts/gst/gstr1')).toBe(elsewhere);

  const month = page.getByLabel('Month');
  const box = (await month.boundingBox())!;
  const show = (await page.getByRole('button', { name: 'Show', exact: true }).boundingBox())!;
  expect(show.width).toBeLessThan(160);
  expect(show.x).toBeGreaterThan(box.x + box.width);
  // Level with the box, the Firefox hint under it included.
  expect(Math.abs(show.y + show.height - (box.y + box.height))).toBeLessThanOrEqual(2);
  // The format is said only where the browser draws a plain text box (Firefox, desktop Safari).
  const plain = await month.evaluate((i) => (i as HTMLInputElement).type === 'text');
  await expect(page.getByText('YYYY-MM, for example 2026-10')).toHaveCount(plain ? 1 : 0);
});

// D-022: on a tablet the bar's words give way (the bell keeps its icon and count), not its one row.
test('the top bar is one row on a tablet and a small laptop', async ({ page }) => {
  for (const width of [600, 768, 1000, 1100, 1232]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/accounts/journal');
    await expect(page.getByRole('button', { name: 'Find' })).toBeVisible();
    expect((await page.locator('.shell-header').boundingBox())!.height, `height at ${width}`).toBeLessThan(70);
    // Find never covers the Menu button, which was the fault.
    const menu = (await page.getByRole('button', { name: 'Menu', exact: true }).boundingBox())!;
    expect(menu.x + menu.width, `Menu at ${width}`).toBeLessThanOrEqual((await page.getByRole('button', { name: 'Find' }).boundingBox())!.x);
    // Words for a screen reader only: drawn 1 px wide.
    for (const words of ['.shell-user-name', '.bell-word']) {
      expect((await page.locator(words).boundingBox())!.width, `${words} at ${width}`).toBeLessThanOrEqual(1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  }
});
