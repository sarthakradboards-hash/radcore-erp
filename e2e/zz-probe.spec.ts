// DO NOT MERGE: what the history looks like after a refused Back.
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('owner') });

test('probe', async ({ page }) => {
  const look = () => page.evaluate(() => {
    const n = (window as unknown as { navigation: { entries(): { url: string }[]; currentEntry: { index: number }; canGoBack: boolean; canGoForward: boolean } }).navigation;
    return JSON.stringify({ at: n.currentEntry.index, entries: n.entries().map((e) => new URL(e.url).pathname), url: location.pathname, length: history.length, back: n.canGoBack, fwd: n.canGoForward });
  });
  const asked: string[] = [];
  let stay = true;
  page.on('dialog', (d) => { asked.push(d.type()); void (stay ? d.dismiss() : d.accept()); });
  await page.goto('/sales/quotes');
  console.log('PROBE start', await look());
  await page.getByRole('link', { name: 'New quote' }).click();
  const notes = page.getByRole('textbox', { name: 'Notes' });
  await notes.click();
  await notes.fill('Half typed');
  console.log('PROBE before', await look());
  await page.evaluate(() => {
    const w = window as unknown as { navigation: EventTarget };
    for (const k of ['navigate', 'navigateerror', 'currententrychange']) w.navigation.addEventListener(k, (e) => console.log('PROBE event', k, (e as unknown as { navigationType?: string }).navigationType ?? '', String((e as unknown as { cancelable?: boolean }).cancelable)));
    window.addEventListener('popstate', () => console.log('PROBE popstate', location.pathname));
  });
  page.on('console', (m) => { if (m.text().startsWith('PROBE')) process.stdout.write(`${m.text()}\n`); });
  await page.evaluate(() => history.back());
  await expect.poll(() => asked.length).toBe(1);
  await page.waitForTimeout(1500);
  console.log('PROBE after-stay', await look());
  await notes.click();
  await page.evaluate(() => history.back());
  await page.waitForTimeout(1500);
  console.log('PROBE after-second asked', asked.length, page.url(), await look().catch((e: Error) => e.message));
});
