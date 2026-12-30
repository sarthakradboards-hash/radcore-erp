// SCRATCH, never merged: is text typed at once into a new section or note box lost (RAD-277)?
import { test } from '@playwright/test';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

for (const url of ['/sales/quotes/new', '/purchases/orders/new']) {
  for (const [button, label] of [['Add a section', 'Section heading'], ['Add a note', 'Note']] as const) {
    for (const wait of [0, 500]) {
      for (const early of [false, true]) {
        test(`typing ${url} ${button} ${wait} ${early ? 'early' : 'ready'}`, async ({ page }) => {
          await page.goto(url);
          // "ready": the form's controls are enabled, so the scripts have taken over. "early": pressed as soon as it can be.
          if (!early) { await page.locator('#main form fieldset.kit-form-controls:not([disabled])').waitFor(); await page.waitForTimeout(1500); }
          const at = () => page.evaluate(() => {
            const e = document.activeElement as HTMLInputElement | null;
            return `${e?.tagName} ${e?.name ?? ''} ${(e?.textContent ?? '').slice(0, 30)}`;
          });
          await page.getByRole('button', { name: button, exact: true }).click();
          const first = await at();
          if (wait > 0) await page.waitForTimeout(wait);
          const before = await at();
          await page.keyboard.type('Typedatoncefastwords');
          const after = await at();
          await page.waitForTimeout(800);
          console.log(`TYPING ${test.info().project.name} ${url} ${button} wait=${wait} ${early ? 'early' : 'ready'} | after click: ${first} | before typing: ${before} | after: ${after} | box="${await page.getByLabel(label, { exact: true }).inputValue()}" rows=${await page.getByLabel(label, { exact: true }).count()}`);
        });
      }
    }
  }
}
