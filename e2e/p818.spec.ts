// Test round only, never merged: Probes: why a box lost its focus, and why one match had no highlight.
import type { Page } from '@playwright/test';
import { test } from './fixtures.ts';
import { customer, item, seed, BUYER } from './o250.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin') });
const N = (k: string, v: unknown) => console.log('V818', test.info().project.name, k, '=>', JSON.stringify(v));
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!); });
const watch = (p: Page) => p.addInitScript(() => {
  const w = window as unknown as { log: string[] }; w.log = [];
  const n = (e: EventTarget | null) => { const x = e as HTMLElement | null; return x === null ? 'none' : `${x.tagName}:${x.getAttribute('name') ?? (x as HTMLInputElement).labels?.[0]?.innerText ?? ''}`; };
  for (const k of ['focusin', 'focusout'] as const) document.addEventListener(k, (e) => w.log.push(`${Math.round(performance.now())} ${k} ${n(e.target)}${k === 'focusin' ? ` ${(new Error().stack ?? '').split('\n').slice(2, 5).map((s) => s.trim().slice(-60)).join(' < ')}` : ''}`), true);
  document.addEventListener('keydown', (e) => w.log.push(`${Math.round(performance.now())} key ${e.key}`), true);
});
const log = (p: Page) => p.evaluate(() => { const w = window as unknown as { log: string[] }; return w.log.splice(0); });
const state = (p: Page) => p.evaluate(() => ({ active: (document.activeElement as HTMLInputElement).labels?.[0]?.innerText ?? document.activeElement?.tagName, open: [...document.querySelectorAll('[cmdk-list]:not([hidden]) [cmdk-item]')].map((x) => `${x.getAttribute('data-selected')} ${(x as HTMLElement).innerText.slice(0, 30)}`) }));

for (const wait of [0, 400, 1500]) test(`p1 item box right after the customer, ${wait} ms`, async ({ page }) => {
  await watch(page); await page.goto('/sales/orders/new'); await customer(page, 'Customer'); await page.waitForTimeout(wait); await log(page);
  const box = page.getByRole('group', { name: /^Line 1\b/ }).getByRole('combobox', { name: 'Item' }); await box.click(); await page.keyboard.type(item('plain').name, { delay: 40 }); await page.waitForTimeout(2000); N(`p1 ${wait}`, { ...(await state(page)), log: (await log(page)).filter((x) => !/key/.test(x)) });
});
test('p2 item box after typing and leaving the customer box', async ({ page }) => {
  await watch(page); await page.goto('/sales/orders/new'); await customer(page, 'Customer'); const c = page.getByRole('combobox', { name: 'Customer', exact: true });
  await c.click(); await page.keyboard.type('OB', { delay: 20 }); await page.getByRole('heading', { level: 1 }).click(); await log(page);
  const box = page.getByRole('group', { name: /^Line 1\b/ }).getByRole('combobox', { name: 'Item' }); await box.focus(); await page.keyboard.type(item('plain').name); await page.waitForTimeout(2000); N('p2', { ...(await state(page)), log: (await log(page)).filter((x) => !/key/.test(x)) });
});
for (const pause of [0, 700]) test(`p3 a longer text after a shorter one, pause ${pause}`, async ({ page }) => {
  await page.goto('/sales/orders/new'); await customer(page, 'Customer'); const box = page.getByRole('group', { name: /^Line 1\b/ }).getByRole('combobox', { name: 'Item' });
  await box.focus(); await page.keyboard.type('OB', { delay: 60 }); await page.waitForTimeout(1200); const first = await state(page); await page.waitForTimeout(pause); await page.keyboard.type(item('plain').name.slice(2), { delay: 90 }); await page.waitForTimeout(1500); const then = await state(page);
  await page.keyboard.press('Enter'); await page.waitForTimeout(500); N(`p3 ${pause}`, { first, then, afterEnter: { ...(await state(page)), box: await box.inputValue() } });
  // The highlight moved by hand first, then narrowed to a match that wasn't it.
  await box.fill(''); await page.keyboard.type('OB'); await page.waitForTimeout(1200); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); const moved = await state(page); await page.keyboard.type(item('plain').name.slice(2), { delay: 90 }); await page.waitForTimeout(1500); N(`p3 moved ${pause}`, { moved, then: await state(page) });
  await box.fill(''); await page.waitForTimeout(300); await page.keyboard.type(item('plain').name); await page.waitForTimeout(1500); N(`p3 cleared ${pause}`, await state(page));
});
test('p4 Escape in a dialog while a picker list is open', async ({ page }) => {
  await page.goto('/admin/workshop'); await page.getByRole('button', { name: 'Add a model' }).click(); const d = page.getByRole('dialog'); const box = d.getByRole('combobox', { name: 'Item' }); await d.getByLabel(/Warranty/).fill('7');
  await box.focus(); await page.keyboard.type('OB '); await page.locator('[cmdk-item]:visible').first().waitFor(); await page.keyboard.press('Escape'); await page.waitForTimeout(600); N('p4 Escape with the list open: the dialog is', await d.count() > 0 ? 'open' : 'CLOSED');
}); void BUYER;

test.describe.configure({ timeout: 180_000 });
