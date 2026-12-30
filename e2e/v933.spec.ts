// Test round only, never merged (RAD-277, #933): a rule's date on one line, a setting's choice whole, no internal numbers, Permissions heads level. Made-up data.
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { main } from './o3.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000 });
const N = (what: string, v: unknown) => console.log(`V933 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const sideways = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
// In WebKit Playwright's own picture adds an inline style, which the page's rules refuse: those lines are the test's, not the app's.
let said: string[] = []; test.beforeEach(({ pageProblems }) => { said = pageProblems; });
const shot = async (p: Page, name: string) => { const had = said.length; await p.screenshot({ path: test.info().outputPath(`${name}.png`) }); await p.waitForTimeout(150); const mine = said.splice(had).filter((x) => !/inline/.test(x) || !/style-src|stylesheet/.test(x)); said.push(...mine); };
const dialog = (p: Page) => p.getByRole('dialog');
const over = (a: { x: number; y: number; width: number; height: number }, b: typeof a) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
for (const width of [320, 360, 1366]) test(`933-1 correct a reverse-charge rule at ${width} px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 640 }); await page.goto('/admin/rcm-rules'); const open = page.getByRole('button', { name: /^Correct / }).first(); await open.focus(); await page.keyboard.press('Enter');
  const head = dialog(page).getByRole('heading').first(), date = head.locator('span'); await expect(head).toHaveText(/^Correct the rule for \S+ from \d{2}-\d{2}-\d{4}$/); await expect(dialog(page)).toHaveAccessibleName(/^Correct the rule for \S+ from \d{2}-\d{2}-\d{4}$/);
  expect(await date.evaluate((e) => e.getClientRects().length)).toBe(1); expect(over((await date.boundingBox())!, (await dialog(page).getByRole('button', { name: 'Close' }).boundingBox())!)).toBe(false); expect(await dialog(page).evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0); expect(await sideways(page)).toBeLessThanOrEqual(0); await expectAccessible(page); await shot(page, `rule-${width}`);
  await page.keyboard.press('Escape'); await expect(dialog(page)).toHaveCount(0); await expect(open).toBeFocused(); await page.getByRole('button', { name: 'Add a rule' }).or(main(page).locator('.admin-toolbar button')).first().click(); await expect(dialog(page).getByRole('heading').first()).not.toContainText('undefined');
});
for (const width of [320, 1366]) test(`933-2 settings at ${width} px: no internal numbers, and each choice of Input credit from shown whole`, async ({ page }) => {
  await page.setViewportSize({ width, height: 720 }); await page.goto('/admin/settings'); await expect(page.getByText('Weekly off paid only after a day worked').first()).toBeVisible(); await expect(main(page)).not.toContainText(/\b(RC|CA|RAD|ADR)-\d/); await expect(main(page)).toContainText('A regular supplier is one registered under GST’s regular scheme.'); await expect(main(page)).toContainText('Regular suppliers only'); expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.getByRole('button', { name: /Input credit from/ }).click(); await page.getByRole('menuitem', { name: 'Change' }).click(); const box = dialog(page).getByRole('combobox', { name: 'Input credit from' }); await expect(box).toBeVisible();
  expect(await box.locator('option').allInnerTexts()).toEqual(expect.arrayContaining(['Regular suppliers only', 'Regular and composition', 'All suppliers']));
  for (const label of ['Regular and composition', 'All suppliers', 'Regular suppliers only']) {
    await box.selectOption({ label }); const room = await box.evaluate((b: HTMLSelectElement) => { const s = getComputedStyle(b), c = document.createElement('canvas').getContext('2d')!; c.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`; return Math.round(b.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) - 16 - c.measureText(b.selectedOptions[0]!.text).width); });
    N(`room for "${label}" at ${width}`, room); expect(room).toBeGreaterThanOrEqual(0); await shot(page, `credit-${width}-${label.replaceAll(' ', '-')}`);
  }
  await expect(dialog(page)).not.toContainText(/\b(RC|CA|RAD|ADR)-\d/); await expectAccessible(page);
});
for (const width of [320, 768, 1366]) test(`933-3 Permissions at ${width} px: the Change buttons are level`, async ({ page }) => {
  await page.setViewportSize({ width, height: 720 }); await page.goto('/admin/permissions'); const change = page.getByRole('link', { name: /^Change / }); await expect(change.first()).toBeVisible(); const boxes = await change.evaluateAll((all) => all.map((e) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; }));
  N(`permission heads at ${width}`, [boxes.length, [...new Set(boxes.map((b) => Math.round(b.y)))]]); expect(Math.max(...boxes.map((b) => b.y)) - Math.min(...boxes.map((b) => b.y))).toBeLessThanOrEqual(1); for (let i = 0; i < boxes.length; i += 1) for (let j = i + 1; j < boxes.length; j += 1) expect(over(boxes[i]!, boxes[j]!)).toBe(false); expect(await sideways(page)).toBeLessThanOrEqual(0); await expectAccessible(page); await shot(page, `permissions-${width}`);
});
// Not #933's: measured for the open question about this dialog, never a fault of this round.
test('933-4 leave types at 320 px, measured only', async ({ page }) => {
  for (const height of [568, 640, 720]) for (const which of ['add', 'edit'] as const) {
    await page.setViewportSize({ width: 320, height }); await page.goto('/hr/leave-types'); await expect(page.getByRole('heading', { level: 1, name: 'Leave types' })).toBeVisible(); const open = which === 'add' ? page.getByRole('button', { name: 'Add a leave type' }) : page.getByRole('button', { name: /^Edit / }).first();
    if (which === 'edit' && !(await open.waitFor({ timeout: 5_000 }).then(() => true, () => false))) { N('leave types', 'none to edit'); continue; }
    await open.click(); const name = dialog(page).getByLabel('Name', { exact: true }), x = dialog(page).getByRole('button', { name: 'Close' }); await expect(name).toBeVisible(); const at = async () => ({ name: await name.boundingBox(), label: await dialog(page).getByText('Name', { exact: true }).first().boundingBox(), close: await x.boundingBox(), scrolled: await dialog(page).evaluate((e) => [e.scrollTop, e.scrollHeight, e.clientHeight]) });
    N(`leave type ${which} at ${height}`, await at()); await shot(page, `leave-${which}-${height}`); await dialog(page).evaluate((e) => { e.scrollTop = 40; }); N(`leave type ${which} at ${height}, scrolled 40`, await at()); await shot(page, `leave-${which}-${height}-scrolled`);
  }
});
