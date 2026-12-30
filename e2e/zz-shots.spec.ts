// Throwaway (RAD-277): phone pictures for the scratch PR only. Never merged.
import { test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

test('pictures', async ({ page }) => {
  await page.addInitScript(() => addEventListener('DOMContentLoaded', () => document.documentElement.style.setProperty('--font-sans', '"Liberation Sans", sans-serif')));
  const shot = (name: string) => page.screenshot({ path: new URL(`./test-results/shots/${name}.png`, import.meta.url).pathname });
  for (const width of [390, 360, 320]) {
    await page.setViewportSize({ width, height: 740 });
    await page.goto('/sales/invoices');
    await page.getByRole('row').nth(1).waitFor();
    await shot(`invoices-${width}`);
    await page.getByRole('button', { name: 'Filters' }).click();
    await shot(`filters-open-${width}`);
    await page.getByRole('searchbox', { name: 'Search by number or party' }).fill('nobody at all');
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await page.getByRole('cell', { name: /No matching invoices/ }).waitFor();
    await page.getByRole('cell', { name: /No matching invoices/ }).scrollIntoViewIfNeeded();
    await shot(`empty-${width}`);
    await page.goto('/sales/orders');
    await page.getByRole('button', { name: 'Filters' }).click();
    await shot(`orders-filters-${width}`);
  }
});
