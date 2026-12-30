// Throwaway (RAD-277): do the Change buttons on Permissions overlap on dev, and does nowrap stop it? Never merged.
// Not the shared fixtures: WebKit's screenshot trips their console guard.
import { expect, test } from '@playwright/test';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

test('measure the Change buttons', async ({ page, browserName }) => {
  for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/admin/permissions');
    const buttons = page.getByRole('link', { name: /^Change / });
    await expect(buttons.first()).toBeVisible();
    for (const when of ['before', 'after']) {
      if (when === 'after') await buttons.evaluateAll((all) => { for (const b of all) (b as HTMLElement).style.minInlineSize = 'max-content'; });
      const boxes = await buttons.evaluateAll((all) => all.map((b) => {
        const r = b.getBoundingClientRect();
        const cell = b.closest('th')!.getBoundingClientRect();
        return { name: b.getAttribute('aria-label'), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
          scrollW: b.scrollWidth, cellX: Math.round(cell.x), cellW: Math.round(cell.width) };
      }));
      const over = boxes.filter((b, i) => boxes.some((o, j) => j !== i && b.x < o.x + o.w - 0.5 && o.x < b.x + b.w - 0.5 && b.y < o.y + o.h && o.y < b.y + b.h));
      console.log(`${browserName} ${width} ${when}: ${over.length} of ${boxes.length} overlap ${JSON.stringify(boxes)}`);
      await page.locator('table.admin-matrix thead').screenshot({ path: test.info().outputPath(`overlap-${browserName}-${width}-${when}.png`) });
    }
  }
});
