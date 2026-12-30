// SCRATCH, never merged: RAD-277 pictures of one open page.
import { expect, type Page } from '@playwright/test';

export async function shoot(page: Page, name: string) {
  const was = page.viewportSize()!;
  await page.waitForTimeout(800);
  for (const width of [1366, 360, 320]) {
    await page.setViewportSize({ width, height: width > 700 ? 768 : 700 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((s) => {
        document.documentElement.dataset['theme'] = s;
        document.documentElement.style.setProperty('--font-sans', '"Liberation Sans"');
      }, theme);
      await page.screenshot({ path: `shots/${name}-${String(width)}-${theme}.png`, fullPage: true });
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), `${name} at ${String(width)}`).toBeLessThanOrEqual(width);
    }
  }
  await page.evaluate(() => { delete document.documentElement.dataset['theme']; });
  await page.setViewportSize(was);
}
