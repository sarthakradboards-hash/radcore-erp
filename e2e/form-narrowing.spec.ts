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
    // As long as a document line's ("Line 1: <item>"): these forms' own are short, and WebKit keeps only a long one wide.
    await heading.evaluate((l) => { l.textContent = 'Line 1: Made-up electric scooter with a long name, black, (SKU-12345678)'; });
    await page.setViewportSize({ width: 320, height: 640 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  }
});
