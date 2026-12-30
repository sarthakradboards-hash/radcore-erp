// RAD-277: a form with a group of fields narrows with the window after it has loaded (WebKit once kept its desktop width).
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

test('the walk-in and intake forms narrow with the window', async ({ page }) => {
  for (const path of ['/crm/walk-in', '/workshop/intake']) {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(path);
    const heading = page.locator('form fieldset legend').first();
    await expect(heading).toBeVisible();
    // As long as a document line's ("Line 1: <item>"): these forms' own are short, and WebKit keeps only a long one wide.
    await heading.evaluate((l) => { l.textContent = 'Line 1: Made-up electric scooter with a long name, black, (SKU-12345678)'; });
    await page.setViewportSize({ width: 320, height: 640 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  }
});

test('a line’s cross sits at the top of the line, in one column with a section’s', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/purchases/orders/new');
  await page.getByRole('button', { name: 'Add a line', exact: true }).click();
  await page.getByRole('button', { name: 'Add a section', exact: true }).click();
  const box = async (name: string) => (await page.getByRole('button', { name, exact: true }).boundingBox())!;
  for (const width of [320, 768]) {
    await page.setViewportSize({ width, height: 640 });
    const [line, section, qty] = [await box('Remove line 1'), await box('Remove section 1'), (await page.getByLabel('Quantity').first().boundingBox())!];
    expect(Math.abs(line.x + line.width - (section.x + section.width)), `at ${width}`).toBeLessThanOrEqual(1);
    // On a phone the cross is in the card's first row, above the boxes; wider, it shares their row.
    if (width < 768) expect(line.y + line.height / 2).toBeLessThan(qty.y);
  }
});
