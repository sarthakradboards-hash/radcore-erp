// RAD-277: what must narrow with the window: forms after they have loaded (WebKit once kept its desktop width), and long names.
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

// The longest names a screen may be given, answered in place of the server's: an opening's title is 80 characters at most.
const LONG = 'Senior electric scooter and rickshaw service mechanic for the Pimpri-Chinchwad';
const ID = '00000000-0000-4000-8000-000000000001';

test('a long store or job name does not widen the page', async ({ page }) => {
  await page.route(/\/api\/(stock\/(locations|positions)|reports\/stock-valuation|hr\/(openings|applicants))(\?|$)/, (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: path.endsWith('locations') ? { items: [{ id: ID, name: LONG }] }
      // The second value is masked, as for a role without cost:read: its hidden words once widened the page from inside the table.
      : path.endsWith('positions') ? { items: ['1234567.89', { masked: '••••••' }].map((value, i) => ({ sku: `MADE-UP-${i}`, name: LONG, locationId: ID, locationName: LONG, qty: '12', unit: 'NOS', value })) }
      : path.endsWith('valuation') ? { totals: { value: '1234567.89' } }
      : path.endsWith('openings') ? { openings: [{ id: ID, title: LONG, open: true }] } : { applicants: [] } });
  });
  for (const [path, shown] of [['/dashboard/stores', page.locator('.dash-legend-list li')], ['/hr/hiring', page.getByLabel('Opening')]] as const) {
    for (const width of [320, 360, 768]) {
      await page.setViewportSize({ width, height: 720 });
      await page.goto(path);
      await expect(shown.first(), path).toBeVisible();
      await page.waitForLoadState('networkidle');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${path} ${width}`).toBeLessThanOrEqual(0);
    }
  }
});

test('the walk-in and intake forms narrow with the window', async ({ page }) => {
  for (const path of ['/crm/walk-in', '/workshop/intake']) {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(path);
    const heading = page.locator('form fieldset legend').first();
    await expect(heading).toBeVisible();
    // The server's HTML shows it too: changed before React has taken over, the text no longer matches (error #418).
    // The form's controls are disabled until then.
    await expect(page.locator('form fieldset.kit-form-controls:enabled').first()).toBeVisible(); // toBeEnabled never fails on a fieldset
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
