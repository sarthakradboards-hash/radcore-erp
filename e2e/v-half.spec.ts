// Test round only, never merged (RAD-277, #1058): a half or wrong month on Attendance and Payroll; stored months in words in settings and the audit log. Made-up data.
import { randomBytes, randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSession, changePerson, lastMonth, seedBooksOpen, seedCompany, seedPaidEmployee, seedPayrollReset, seedPerson, seedSetting, seedStatutoryConfirmed, type Person } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ actionTimeout: 20_000, expectedStatuses: [422] });
test.describe.configure({ mode: 'default', timeout: 240_000 });
const WIDTHS = [1366, 768, 390, 320], u = randomBytes(3).toString('hex').toUpperCase(), today = indiaDate(new Date()), HERE = today.slice(0, 7), PAY = lastMonth();
const NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const words = (m: string) => `${NAMES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`, START = '2026-09', HALF = 'Type both the month and the year.', WRONGLY = 'Type a real month, as YYYY-MM.';
const N = (what: string, v: unknown) => console.log(`VH ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const main = (p: Page) => p.locator('#main'), box = (p: Page) => main(p).getByLabel('Month', { exact: true });
let admin: Person, accounts: Person, worker: Person;
test.beforeAll(async () => {
  test.setTimeout(240_000); await seedCompany(); await openYearFor(today);
  admin = await seedPerson('admin', { name: `Follow Admin ${u}` }); accounts = await seedPerson('accounts', { name: `Follow Accounts ${u}` });
  worker = await seedPerson('stores', { name: `Follow Worker ${u}` }); await seedPaidEmployee(worker, '31000.00', PAY);
  await seedPayrollReset(PAY); await seedSetting('hr.rules_confirmed', true); await seedStatutoryConfirmed(); await seedBooksOpen(PAY); await seedSetting('gst.filing_start', START);
});
async function open(page: Page, baseURL: string, who: Person, path: string) {
  const a = await apiSession(baseURL, who.email); await changePerson(page, (await a.storageState()).cookies); await a.dispose(); await page.goto(path);
  await page.waitForFunction(() => Object.keys(document.querySelector('main') ?? {}).some((k) => k.startsWith('__reactFiber')));
}
const raw = (page: Page) => page.evaluate(() => { const month = /(?<![\d-])20\d\d-(0[1-9]|1[0-2])(?![\d-])/, found: string[] = [], walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) if (n.parentElement?.closest('script, style, noscript, option') == null && month.test(n.textContent ?? '')) found.push(n.textContent!); return found; });
async function looks(page: Page, what: string) {
  for (const mode of ['light', 'dark']) { await page.evaluate((x) => { document.documentElement.dataset['theme'] = x; }, mode);
    for (const width of WIDTHS) { await page.setViewportSize({ width, height: 800 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} ${mode} ${width}`).toBeLessThanOrEqual(0); if (width === 1366 || width === 320) await expectAccessible(page); } }
  await page.setViewportSize({ width: 1366, height: 800 });
}
/** Said on the box, in view beside it, and heard: the box is marked and described by it. */
async function said(page: Page, what: string, SAY: string) {
  await expect(box(page), what).toHaveAttribute('aria-invalid', 'true'); await expect(box(page), what).toHaveAccessibleDescription(new RegExp(SAY.replace('.', '\\.'))); await expect(main(page).getByText(SAY, { exact: true }), what).toBeVisible(); await expect(main(page).locator('.kit-field-error'), what).toHaveCount(1);
}

test('h1 Payroll: half a month is said on the box, Prepare is off, Enter opens and sends nothing, and a whole month clears it', async ({ page, baseURL }) => {
  await open(page, baseURL!, admin, '/hr/payroll'); await expect(page.getByRole('table', { name: 'Payroll months' })).toBeVisible(); const go = page.getByRole('button', { name: 'Prepare the month' }), error = main(page).locator('.kit-field-error'), sent: string[] = [], [Y, M] = PAY.split('-') as [string, string], name = NAMES[Number(M) - 1]!.slice(0, 3);
  page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/api/payroll')) sent.push(r.url()); }); await expect(error).toHaveCount(0);
  const refused = async (what: string) => { await said(page, what, HALF); await expect(go, what).toBeDisabled(); await page.keyboard.press('Enter'); await expect(page.getByRole('table', { name: /^Payslips for/ }), what).toHaveCount(0); await expect(main(page).getByRole('alert'), what).toHaveCount(0); };
  await box(page).focus(); await page.keyboard.type(name); await refused('the month only'); await looks(page, 'payroll, half a month'); await box(page).blur(); await refused('after leaving the box');
  // Finished, it is accepted; half taken away again, it is said again; emptied, nothing is said.
  await box(page).focus(); await page.keyboard.type(name); await page.keyboard.press('ArrowRight'); await page.keyboard.type(Y, { delay: 120 }); await expect(box(page)).toHaveValue(PAY); await expect(error).toHaveCount(0); await expect(box(page)).toHaveAttribute('aria-invalid', 'false'); await expect(go).toBeEnabled();
  await page.keyboard.press('Backspace'); await refused('the year taken away'); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('Backspace'); await expect(error).toHaveCount(0); await expect(go).toBeDisabled();
  await page.keyboard.press('ArrowRight'); await page.keyboard.type(Y, { delay: 120 }); await refused('the year only'); await page.waitForTimeout(500); expect(sent).toEqual([]);
  await box(page).fill(PAY); await expect(error).toHaveCount(0); await go.click(); await expect(page.getByRole('table', { name: `Payslips for ${words(PAY)}` })).toBeVisible(); expect(sent).toHaveLength(1);
});
test('h2 GST filings: a month before the first is refused in its own words, a later one as a gap, and the first is accepted', async ({ page, baseURL }) => {
  await open(page, baseURL!, accounts, '/accounts/gst/filings'); const form = page.getByRole('region', { name: 'Mark a return filed' }), month = form.getByLabel('Month', { exact: true }), go = form.getByRole('button', { name: 'Mark as filed' }), list = page.getByRole('table', { name: 'Returns filed' }).or(main(page).getByRole('table').last());
  const BEFORE = 'This month is before the first month filed from RadCore, set in Admin settings. Mark only months from then on.', GAP = 'Mark the months in order: an earlier month of this return isn’t marked filed.'; await form.getByLabel('ARN', { exact: true }).fill(`AA27${u}0009`);
  for (const [m, words_] of [['2026-08', BEFORE], ['2025-03', BEFORE], ['2026-10', GAP]] as const) { await month.fill(m); await go.click(); await expect(form.getByText(words_), m).toBeVisible(); N(`filing ${m}`, (await form.getByRole('alert').allInnerTexts()).join(' | ')); }
  await month.fill('2026-08'); await go.click(); await expect(form.getByText(BEFORE)).toBeVisible(); await expect(form.getByText(GAP)).toHaveCount(0); await looks(page, 'filing refused'); await expect(list).toContainText('No return is marked filed yet.');
  await month.fill(START); await go.click(); await expect(list.getByRole('row').filter({ hasText: words(START) })).toContainText('Filed'); await expect(form.getByRole('alert').filter({ hasText: /./ })).toHaveCount(0); N('the first month', (await list.getByRole('row').filter({ hasText: words(START) }).innerText()).replace(/\s+/g, ' '));
  // The server's own words, said to the caller of the API.
  const a = await apiSession(baseURL!, accounts.email), res = await a.post('/api/gst/filings', { data: { return: 'gstr1', month: '2026-08', arn: `AA27${u}0010`, filedOn: today }, headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL!).origin } }), body = (await res.json()) as { code: string; message: string }; await a.dispose(); N('server', [res.status(), body]); expect([body.code, body.message]).toEqual(['filing_before_start', `Filing in RadCore starts with ${words(START)}`]);
});
