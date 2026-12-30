// SCRATCH, never merged: one picture per size and theme, and a note of any sideways scroll.
import type { Page } from '@playwright/test';
import { test } from '@playwright/test';

export async function shoot(page: Page, name: string) {
  // GitHub's machine has no bold in its default font; show the pages in one that has, so weights can be judged.
  await page.evaluate(() => document.documentElement.style.setProperty('--font-sans', '"Liberation Sans", sans-serif'));
  const before = page.viewportSize()!;
  for (const [width, height] of [[1366, 768], [768, 900], [320, 640]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      await page.evaluate((s) => { document.documentElement.dataset['theme'] = s; }, scheme);
      await page.screenshot({ path: `shots/${test.info().project.name}/${name}-${width}-${scheme}.png`, fullPage: true });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (over > 0) console.log(`SIDEWAYS ${name} ${width} ${scheme} ${over}px`);
      // Nothing inside the line table may be wider than its place, so no amount is cut off.
      const cut = await page.evaluate(() => [...document.querySelectorAll('.kit-table-stack .kit-table-scroll, .record-lines, .record-lines .record-line, .record-amount, .record-total, .record-line input[inputmode="decimal"]')]
        .filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > document.documentElement.clientWidth + 1)
        .map((e) => e.className));
      // Cards where a table is wanted: the headings are clipped away.
      const cards = await page.evaluate(() => [...document.querySelectorAll('.kit-table-stack thead')]
        .filter((h) => getComputedStyle(h).position === 'absolute').map((h) => h.closest('table')!.caption?.textContent));
      if (cards.length > 0) console.log(`CARDS ${test.info().project.name} ${name} ${width} ${scheme} ${cards.join(' | ')}`);
      if (cut.length > 0) console.log(`CUT ${name} ${width} ${scheme} ${cut.join(', ')}`);
    }
  }
  await page.setViewportSize(before);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => { document.documentElement.dataset['theme'] = 'light'; });
}
