// Test round only, never merged (RAD-278, #1303): Counted at in other time zones. Made-up data.
import { expect, test } from './fixtures.ts';
import { formatMoment } from '@radcore/lib-common';
import { call, enc, main, open, seedSales, today } from './o3.ts';
import { stateFor } from './people.ts';
import type { Locator, Page } from '@playwright/test';
async function pick(page: Page, label: RegExp, text: string, within: Locator | Page = page) { const c = within.getByRole('combobox', { name: label }); await c.click(); await c.fill(text); await page.getByRole('option').filter({ hasText: text }).first().click(); }
test.use({ actionTimeout: 15_000, storageState: stateFor('admin') });
test.describe.configure({ timeout: 240_000 });
const say = (what: string, v: unknown) => console.log(`OC3 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
let s: Awaited<ReturnType<typeof seedSales>>;
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); s = await seedSales(browser, baseURL!); });
/** India's clock as a datetime box writes it. */
const india = (d = new Date()) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 16);

for (const zone of ['Asia/Kolkata', 'America/New_York', 'Asia/Tokyo']) test.describe(zone, () => {
  test.use({ timezoneId: zone, expectedStatuses: [422] });
  test(`Counted at, the browser in ${zone}`, async ({ page }) => {
    const moment = new Date(Date.now() - 3 * 3_600_000); moment.setSeconds(0, 0);
    const { id } = await call<{ id: string }>(page.request, 'post', '/stock/counts', { locationId: s.locationId, countedAt: moment.toISOString(), businessDate: today, reason: 'E2E: count', lines: [{ itemId: s.itemId, batchId: s.batchId, qty: '11.000', serials: [] }] });
    await open(page, `/stock/counts/${id}`); await expect(main(page)).toContainText(formatMoment(moment)); await open(page, '/stock/counts'); await expect(main(page)).toContainText(formatMoment(moment));
    await open(page, `/stock/counts/${id}/edit`); const box = main(page).getByLabel(/^Counted at/), shown = await box.inputValue(); say(`${zone} the edit form`, { shown, india: india(moment) }); expect.soft(shown, 'the edit form shows India time').toBe(india(moment));
    // Typed as India's clock on the wall and saved: what the count then says.
    await box.fill(india(moment)); await main(page).getByRole('button', { name: /^Save/ }).click(); await page.waitForURL(new RegExp(`/stock/counts/${id}$`), { timeout: 8_000 }).catch(() => undefined); const at = String((await call<{ countedAt: string }>(page.request, 'get', `/stock/counts/${id}?input=${enc({ id })}`)).countedAt); say(`${zone} typed in India time, kept as`, { typed: formatMoment(moment), kept: formatMoment(at), url: new URL(page.url()).pathname, said: await page.getByRole('alert').allInnerTexts() }); expect.soft(formatMoment(at)).toBe(formatMoment(moment));
    // Saved again without touching the time: the same moment.
    const kept = async (x: string) => String((await call<{ countedAt: string }>(page.request, 'get', `/stock/counts/${x}?input=${enc({ id: x })}`)).countedAt);
    await open(page, `/stock/counts/${id}/edit`); await main(page).getByLabel('Reason').fill('Only the reason changed'); await main(page).getByRole('button', { name: /^Save/ }).click(); await page.waitForURL(new RegExp(`/stock/counts/${id}$`)); await expect(main(page)).toContainText('Only the reason changed'); say(`${zone} saved untouched`, { was: moment.toISOString(), now: await kept(id) }); expect.soft(new Date(await kept(id)).getTime()).toBe(moment.getTime());
    // A new count made on the screen, its time left as it opened, then typed.
    for (const typed of [null, india(moment)]) {
      await open(page, '/stock/counts/new'); await pick(page, /^Place$/, `Bhiwandi central warehouse and returns processing store ${s.u}`); await main(page).getByLabel('Reason').fill('Made on the screen'); const one = page.getByRole('group', { name: /^Line 1\b/ }); await pick(page, /^Item/, s.u, one); await one.getByLabel('Batch', { exact: true }).selectOption({ label: 'B1' }); await one.getByLabel('Found', { exact: true }).fill('11');
      const b = main(page).getByLabel(/^Counted at/); if (typed !== null) await b.fill(typed); const held = await b.inputValue(); await main(page).getByRole('button', { name: 'Save the count' }).click(); await page.waitForURL(/\/stock\/counts\/[0-9a-f-]{36}$/); const made = new URL(page.url()).pathname.split('/').pop()!, got = await kept(made); say(`${zone} made on the screen`, { held, kept: got, page: formatMoment(got) }); expect.soft(india(new Date(got))).toBe(held); await expect(main(page)).toContainText(formatMoment(got));
    }
    // Ahead of India's now is still refused.
    await open(page, `/stock/counts/${id}/edit`); await box.fill(india(new Date(Date.now() + 3_600_000))); await main(page).getByRole('button', { name: /^Save/ }).click(); await expect(page.getByText('The count can’t be taken in the future.').first()).toBeVisible();
    await open(page, '/stock/counts/new'); const fresh = await main(page).getByLabel(/^Counted at/).inputValue(), day = await main(page).getByLabel('Date', { exact: true }).inputValue().catch(() => 'no Date box'); say(`${zone} a new count starts at`, { fresh, india: india(), day, hint: (await main(page).innerText()).match(/When the count was taken[^\n]*/)?.[0] }); expect.soft(Math.abs(Date.parse(`${fresh}Z`) - Date.parse(`${india()}Z`)), 'a new count starts at India’s now').toBeLessThanOrEqual(180_000);
  });
});

