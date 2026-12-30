// Test round only, never merged (RAD-274, #871 at cd4f7ede): To pay when it can't be loaded. Made-up data.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { as, btn, focused, main } from './o3.ts';
import { seedRole, stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000, expectedStatuses: [403, 404, 422, 503] });
test.describe.configure({ timeout: 180_000 });
const SERVER = 'RadCore could not answer. Try again, and if it keeps happening, tell your admin.', LOST = 'RadCore could not be reached. Check the connection, then try again.', REFUSED = 'You can’t see this. Ask an admin if you need to.', GONE = 'This supplier couldn’t be found or opened.';
const say = (what: string, v: unknown) => console.log(`O871B ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const text = async (p: Page) => (await main(p).innerText()).replace(/\s+/g, ' ').slice(0, 500);
const narrow = async (p: Page, what: string) => { await expectAccessible(p); for (const w of [1366, 320]) { await p.setViewportSize({ width: w, height: 800 }); expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} at ${w}: nothing to swipe`).toBeLessThanOrEqual(0); if (test.info().project.name !== 'webkit') await p.screenshot({ path: `e2e/shots/871b-${test.info().project.name}-${what}-${w}.png` }); } await p.setViewportSize({ width: 1366, height: 800 }); };
const down = { status: 503, contentType: 'application/json', body: '{"error":{"code":"unavailable","message":"E2E down","requestId":"e2e"}}' };
const API = { list: /\/api\/to-pay\?/, supplier: /\/api\/to-pay\/[0-9a-f-]{36}/ };

test('871b a supplier that can not be opened', async ({ page }) => {
  await page.goto(`/accounts/to-pay/${randomUUID()}`); await expect(main(page).getByRole('alert')).toHaveText(GONE, { timeout: 30_000 }); say('unknown supplier', await text(page));
  await expect(main(page).getByRole('heading', { level: 1 })).toHaveText('This could not be opened'); await expect(btn(page, 'Try again')).toBeVisible(); await expect(btn(page, 'Register payment')).toHaveCount(0); await narrow(page, 'unknown');
  for (const [name, how, words] of [['down', 'fulfil', SERVER], ['lost', 'abort', LOST]] as const) {
    await page.route(API.supplier, (r) => (how === 'abort' ? r.abort('aborted') : r.fulfill(down))); await page.goto(`/accounts/to-pay/${randomUUID()}`);
    await expect(main(page).getByRole('alert')).toHaveText(words, { timeout: 30_000 }); say(`supplier, ${name}`, await text(page)); await expect(main(page)).not.toContainText(GONE);
    await page.unroute(API.supplier); await btn(page, 'Try again').click(); await expect(main(page).getByRole('alert')).toHaveText(GONE, { timeout: 30_000 }); say(`supplier, ${name}, tried again: cursor`, await focused(page));
  }
  await main(page).getByRole('link', { name: 'Back to To pay' }).click(); await expect(page).toHaveURL(/\/accounts\/to-pay$/); await expect(main(page).getByRole('heading', { level: 1, name: 'To pay' })).toBeVisible();
});

test('871b the list when it fails to load, then loads', async ({ page }) => {
  for (const [name, how, words] of [['down', 'fulfil', SERVER], ['lost', 'abort', 'The list could not be loaded. Check the connection, then try again.']] as const) {
    await page.route(API.list, (r) => (how === 'abort' ? r.abort('aborted') : r.fulfill(down))); await page.goto('/accounts/to-pay');
    await expect(main(page).getByText(words)).toBeVisible({ timeout: 30_000 }); say(`list, ${name}`, await text(page)); await expect(main(page)).not.toContainText('Nothing is owed to anyone'); await expect(main(page)).not.toContainText('₹'); await narrow(page, `list-${name}`);
    await page.unroute(API.list); await btn(page, 'Try again').click(); await expect(main(page).getByText(words)).toHaveCount(0, { timeout: 30_000 }); await expect(main(page)).toContainText('₹', { timeout: 30_000 }); say(`list, ${name}, tried again`, [await text(page), await focused(page)]);
  }
});

test('871b without the right: told so, and nothing to try again', async ({ page, baseURL }) => {
  const key = `t_norep_${randomUUID().slice(0, 6)}`.replace(/\d/g, 'x'); await seedRole(key, key, ['session:read', 'payments:write', 'parties:read']); await page.context().clearCookies(); await as(page, baseURL!, key);
  for (const path of ['/accounts/to-pay', `/accounts/to-pay/${randomUUID()}`]) { await page.goto(path); await expect(main(page).getByText(REFUSED)).toBeVisible({ timeout: 30_000 }); say(`refused ${path.slice(0, 18)}`, await text(page)); await expect(btn(page, 'Try again')).toHaveCount(0); await expect(main(page)).not.toContainText('₹'); }
});
