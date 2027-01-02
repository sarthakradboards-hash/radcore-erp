// Test round only, never merged (RAD-278, last checks part B): Counted at in other time zones; the public payslip and invoice links. Made-up data.
import type { Browser } from '@playwright/test';
import { expect, expectAccessible, showTheme, test } from './fixtures.ts';
import { formatMoment } from '@radcore/lib-common';
import { btn, call, enc, faults, main, open, seedSales, sql, today } from './o3.ts';
import { apiSignIn, seedEmployee, seedPaidMonth, seedPayrollReset, seedPerson, stateFor } from './people.ts';
test.use({ actionTimeout: 15_000, storageState: stateFor('admin') });
test.describe.configure({ timeout: 240_000 });
const say = (what: string, v: unknown) => console.log(`OB3 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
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
    await open(page, '/stock/counts/new'); const fresh = await main(page).getByLabel(/^Counted at/).inputValue(), day = await main(page).getByLabel('Date', { exact: true }).inputValue().catch(() => 'no Date box'); say(`${zone} a new count starts at`, { fresh, india: india(), day, hint: (await main(page).innerText()).match(/When the count was taken[^\n]*/)?.[0] }); expect.soft(Math.abs(Date.parse(`${fresh}Z`) - Date.parse(`${india()}Z`)), 'a new count starts at India’s now').toBeLessThanOrEqual(180_000);
  });
});

async function look(browser: Browser, path: string, what: string, has: string[]) {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, timezoneId: 'America/New_York', viewport: { width: 320, height: 700 } }), page = await ctx.newPage(), bad: string[] = []; page.on('console', (m) => { if (m.type() === 'error') bad.push(m.text()); }); page.on('pageerror', (e) => bad.push(String(e)));
  try { await open(page, path); for (const x of has) await expect(page.locator('main')).toContainText(x); say(`${what} reads`, (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 1400));
    for (const theme of ['light', 'dark'] as const) for (const width of [320, 390, 1366]) { await page.setViewportSize({ width, height: 700 }); await showTheme(page, theme); await page.waitForTimeout(200); const f = await faults(page); say(`${what} ${width} ${theme}`, f); expect.soft(f.filter((y) => !y.startsWith('broken word') && !y.startsWith('scrolls inside')), `${what} ${width} ${theme}`).toEqual([]); await expectAccessible(page); }
    say(`${what} console`, bad); expect.soft(bad).toEqual([]);
  } finally { await ctx.close(); }
}
test('the invoice link, a long name, 320 and dark', async ({ browser, page }) => { const { path } = await call<{ path: string }>(page.request, 'post', `/sales/invoices/${s.open.id}/links`, { id: s.open.id }); await look(browser, path, 'invoice', [s.open.number, s.DEALER, '2,100.00']); });
test('the payslip link, long name and deductions, 320 and dark', async ({ browser, baseURL }) => {
  const M = '2033-08', who = await seedPerson('stores', { name: `Lakshminarayanan Venkatasubramanian Krishnamurthy ${s.u}` }), e = await seedEmployee(who); try { const [slip] = await seedPaidMonth(M, [{ employeeId: e, net: '1234567.00', account: false }]); await sql(`update radcore.payslips set basic = basic + 223456.78, hra = 100000, other_allowances = 50000, tds = 363456.78, advance_recovered = 10000 where id = $1`, [slip], true); const api = await apiSignIn(baseURL!, who.email), { path } = await call<{ path: string }>(api, 'post', `/me/payslips/${slip}/links`, { id: slip }); await look(browser, path, 'payslip', ['August 2033', '12,34,567.00', '3,63,456.78']); await api.dispose(); } finally { await seedPayrollReset(M); }
});
test('a wrong or missing token says so', async ({ browser }) => { for (const kind of ['invoice', 'payslip']) for (const tail of ['', '#token=nonsense']) { const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 320, height: 700 } }), p = await ctx.newPage(); await p.goto(`/l/${kind}${tail}`); await expect(p.getByRole('alert').filter({ hasText: /\w/ }).first()).toBeVisible(); say(`/l/${kind}${tail}`, (await p.locator('main').innerText()).replace(/\s+/g, ' ')); await showTheme(p, 'dark'); await expectAccessible(p); await ctx.close(); } void btn; });
