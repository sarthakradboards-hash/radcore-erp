// Test round only, never merged: what a full date typed key by key does in a date box, on the page's boxes and on a bare one (RAD-269).
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin') });
const D = '2027-01-15';
const WAYS = [['iso', '2027-01-15'], ['m/d/y', '01/15/2027'], ['d/m/y', '15/01/2027'], ['mdy', '01152027'], ['dmy', '15012027']] as const;
const state = (b: Locator) => b.evaluate((e) => { const i = e as HTMLInputElement; return [i.value, i.validity.badInput, document.activeElement === i]; });
async function types(page: Page, name: string, box: () => Locator, fresh: () => Promise<unknown>) {
  const out: Record<string, unknown> = {};
  for (const [way, keys] of WAYS) {
    await fresh(); await expect(box()).toBeEnabled(); await page.waitForTimeout(500); await box().fill(''); await box().focus(); const by: string[] = [];
    for (const k of keys) { await page.keyboard.type(k); by.push(String((await state(box()))[0])); }
    const typed = await state(box()); await page.waitForTimeout(500); const later = await state(box()); await page.keyboard.press('Tab'); out[way] = { by: by.join('|'), typed, later, left: (await state(box())).slice(0, 2) };
  }
  await fresh(); await box().fill(D); out['fill'] = await state(box());
  console.log('D818', test.info().project.name, name, '=>', JSON.stringify(out));
}
test('a full date typed into the invoice’s due date, the order’s date and a bare box', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const box = (name: string) => () => page.getByLabel(name, { exact: true }).first();
  await types(page, 'New invoice Due date', box('Due date'), () => page.goto('/sales/invoices/new-items'));
  await types(page, 'New order Date', box('Date'), () => page.goto('/sales/orders/new'));
  const bare = await browser.newPage(); await types(bare, 'bare box, no app', () => bare.locator('input'), () => bare.setContent('<label>x <input type="date"></label><button>b</button>')); await bare.close();
});
