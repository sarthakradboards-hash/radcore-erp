// SCRATCH, never merged: one picture per size and theme, and a note of any sideways scroll.
import type { Page } from '@playwright/test';
import { test } from '@playwright/test';

export async function shoot(page: Page, name: string) {
  // GitHub's machine has no bold in its default font; show the pages in one that has, so weights can be judged.
  await page.evaluate(() => document.documentElement.style.setProperty('--font-sans', '"Liberation Sans", sans-serif'));
  const before = page.viewportSize()!;
  for (const [width, height] of [[1366, 768], [360, 740], [320, 640]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      await page.evaluate((s) => { document.documentElement.dataset['theme'] = s; }, scheme);
      await page.screenshot({ path: `shots/${test.info().project.name}/${name}-${width}-${scheme}.png`, fullPage: true });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (over > 0) console.log(`SIDEWAYS ${name} ${width} ${scheme} ${over}px`);
    }
  }
  await page.setViewportSize(before);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => { document.documentElement.dataset['theme'] = 'light'; });
}
