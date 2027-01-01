// Test round only, never merged (RAD-277, #1030): a half or wrong month on Attendance and Payroll; stored months in words in settings and the audit log. Made-up data.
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
const N = (what: string, v: unknown) => console.log(`VF ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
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
const WRONG = ['2026-1', '2026-13', '2026-00', '10-2026', 'October 2026', 'abc', '2026-10-01', ''];

test('f1 Attendance: half or wrong months are said, the table stays, nothing is asked for; a right one loads', async ({ page, baseURL, browserName }) => {
  await open(page, baseURL!, admin, '/hr/attendance'); const table = page.getByRole('table', { name: 'Attendance' }), name = table.getByRole('link', { name: new RegExp(worker.name) }); await expect(name).toHaveAttribute('href', new RegExp(`month=${HERE}`)); await expect(box(page)).toHaveValue(HERE); await expect(box(page)).toHaveAttribute('aria-invalid', 'false');
  const asked: string[] = []; page.on('request', (r) => { if (new URL(r.url()).pathname === '/api/hr/attendance') asked.push(decodeURIComponent(new URL(r.url()).search)); });
  const kept = async (what: string, month: string) => { await said(page, what, what.startsWith('"') && what !== '""' ? WRONGLY : HALF); await expect(name, what).toHaveAttribute('href', new RegExp(`month=${month}`)); await expect(main(page).getByText('Loading…'), what).toHaveCount(0); expect(asked, what).toEqual([]); };
  const native = await box(page).evaluate((e: HTMLInputElement) => e.type === 'month'); expect(native).toBe(browserName === 'chromium');
  if (native) {
    await box(page).focus(); await page.keyboard.press('Backspace'); await kept('no month part', HERE); expect(await box(page).evaluate((e: HTMLInputElement) => e.validity.badInput), 'the year stays in the box').toBe(true); await expect(box(page)).toBeFocused();
    await page.keyboard.type(NAMES[Number(HERE.slice(5)) - 1]!.slice(0, 3)); await expect(box(page)).toHaveValue(HERE); await expect(main(page).locator('.kit-field-error')).toHaveCount(0);
    await box(page).fill(''); await kept('empty', HERE);
  } else for (const wrong of WRONG) { await box(page).fill(wrong); await kept(`"${wrong}"`, HERE); await expect(box(page)).toHaveValue(wrong); await expect(box(page)).toBeFocused(); }
  await looks(page, 'attendance, refused'); asked.length = 0;
  await box(page).fill(PAY); await expect(name).toHaveAttribute('href', new RegExp(`month=${PAY}`)); await expect(main(page).locator('.kit-field-error')).toHaveCount(0); await expect(box(page)).toHaveAttribute('aria-invalid', 'false'); expect(asked).toHaveLength(1); expect(asked[0]).toContain(PAY);
  // A month typed key by key, as a person does.
  asked.length = 0; await box(page).focus();
  if (native) { await page.keyboard.type(NAMES[Number(HERE.slice(5)) - 1]!.slice(0, 3)); await page.keyboard.press('ArrowRight'); await page.keyboard.type(HERE.slice(0, 4), { delay: 150 }); } else { await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.type(HERE, { delay: 60 }); }
  await expect(name).toHaveAttribute('href', new RegExp(`month=${HERE}`)); await expect(box(page)).toHaveValue(HERE); await page.waitForTimeout(800); N('asked while typing', asked); await expect(main(page).getByRole('alert')).toHaveCount(0);
  await name.click(); await expect(page.getByRole('heading', { level: 1 })).toHaveText(`${worker.name} · ${words(HERE)}`);
});
test('f2 Payroll: a wrong month is said on the box, Prepare is off and Enter sends nothing; a right one is prepared', async ({ page, baseURL, browserName }) => {
  await open(page, baseURL!, admin, '/hr/payroll'); await expect(page.getByRole('table', { name: 'Payroll months' })).toBeVisible(); const go = page.getByRole('button', { name: 'Prepare the month' }), sent: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/api/payroll')) sent.push(r.url()); }); await expect(go).toBeDisabled(); await expect(main(page).locator('.kit-field-error')).toHaveCount(0); await expect(box(page)).toHaveAttribute('aria-invalid', 'false');
  if (browserName === 'chromium') { await box(page).focus(); await page.keyboard.type('Oct'); await expect(go).toBeDisabled(); await page.keyboard.press('Enter'); N('payroll, half a month in the native box', { said: await main(page).locator('.kit-field-error').count(), half: await box(page).evaluate((e: HTMLInputElement) => e.validity.badInput) }); }
  else for (const wrong of WRONG.filter((w) => w !== '')) { await box(page).fill(wrong); await said(page, `"${wrong}"`, WRONGLY); await expect(go).toBeDisabled(); await page.keyboard.press('Enter'); await expect(main(page).getByRole('alert')).toHaveCount(0); if (wrong === '2026-13') await looks(page, 'payroll, refused'); await box(page).focus(); }
  await page.waitForTimeout(500); expect(sent).toEqual([]);
  await box(page).fill(PAY); await expect(main(page).locator('.kit-field-error')).toHaveCount(0); await expect(go).toBeEnabled(); await box(page).focus(); await page.keyboard.press('Enter'); await expect(page.getByRole('table', { name: `Payslips for ${words(PAY)}` })).toContainText(worker.name); expect(sent).toHaveLength(1);
});
test('f3 settings and the audit log say a stored month in words', async ({ page, baseURL }) => {
  await open(page, baseURL!, admin, '/admin/settings'); const row = main(page).getByRole('row').filter({ hasText: 'First month filed from RadCore' }); await expect(row).toContainText(words(START)); expect(await raw(page)).toEqual([]); await looks(page, 'settings'); N('settings row', (await row.innerText()).replace(/\s+/g, ' '));
  await open(page, baseURL!, admin, '/admin/audit'); await main(page).locator('select[name="tableName"]').selectOption('settings'); await main(page).getByRole('button', { name: 'Show', exact: true }).or(main(page).locator('form button[type="submit"]')).first().click();
  const said = main(page).getByRole('row').filter({ hasText: words(START) }); await expect(said.first()).toBeVisible(); N('audit row', (await said.first().innerText()).replace(/\s+/g, ' ')); expect(await raw(page)).toEqual([]); await looks(page, 'audit log');
});
test('f4 the audit log keeps a text that only looks like a month as it was typed', async ({ page, baseURL }) => {
  const a = await apiSession(baseURL!, admin.email), origin = new URL(baseURL!).origin, post = async (path: string, data: object) => { const r = await a.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } }); expect(r.status(), await r.text()).toBe(200); return (await r.json()) as { id: string }; };
  const { id: categoryId } = await post('/item-categories', { name: `Follow goods ${u}` }); const item = await post('/items', { sku: '2026-10', name: `Follow part ${u}`, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '10.00' }); await a.dispose();
  await open(page, baseURL!, admin, '/admin/audit'); await main(page).locator('input[name="recordId"]').fill(item.id); await main(page).locator('form button[type="submit"]').first().click();
  const row = main(page).getByRole('row').filter({ hasText: `Follow part ${u}` }); await expect(row).toHaveCount(1); for (const s of await row.locator('details > summary').all()) await s.click();
  const pairs = await row.locator('dl > div').evaluateAll((all) => all.map((d) => [d.querySelector('dt')?.textContent, d.querySelector('dd')?.textContent])); N('the item’s row', pairs); expect(pairs.find(([k]) => /sku/i.test(k ?? ''))?.[1]).toBe('2026-10');
});
test('f5 what the filing screen says for a month before the first one (only written down)', async ({ page, baseURL }) => {
  await open(page, baseURL!, accounts, '/accounts/gst/filings'); const form = page.getByRole('region', { name: 'Mark a return filed' }); await form.getByLabel('Month', { exact: true }).fill('2026-08'); await form.getByLabel('ARN', { exact: true }).fill(`AA27${u}0009`); await form.getByRole('button', { name: 'Mark as filed' }).click();
  await expect(form.getByRole('alert').first()).toBeVisible(); N('filing before the start', (await form.getByRole('alert').allInnerTexts()).join(' | '));
});
for (const [path, name] of [['/hr/attendance', 'Attendance'], ['/hr/payroll', 'Payroll']] as const) test(`f6 ${name}: with slow scripts the box can't be typed in until the screen is ready, and what is typed then is kept`, async ({ page, baseURL, browserName }) => {
  const a = await apiSession(baseURL!, admin.email); await changePerson(page, (await a.storageState()).cookies); await a.dispose();
  await page.route('**/_next/static/**/*.js*', async (r) => { await new Promise((ok) => setTimeout(ok, 1500)); await r.continue(); });
  const bad = browserName === 'chromium' ? PAY : '2026-13';
  for (const how of ['first visit', 'reload']) {
    await (how === 'reload' ? page.reload({ waitUntil: 'commit' }) : page.goto(path, { waitUntil: 'commit' }));
    const early = await box(page).evaluate((e: HTMLInputElement) => ({ disabled: e.disabled, ready: Object.keys(e).some((k) => k.startsWith('__reactFiber')) })); N(`${name}, ${how}, as it first shows`, early); if (!early.ready) expect(early.disabled).toBe(true);
    await box(page).fill(bad); await expect(box(page)).toHaveValue(bad); if (bad !== PAY) await said(page, how, WRONGLY); await page.waitForTimeout(2500); await expect(box(page), `${how}: still there later`).toHaveValue(bad); await expect(box(page)).toBeEnabled();
    if (name === 'Payroll') { const go = page.getByRole('button', { name: 'Prepare the month' }); if (bad === PAY) await expect(go).toBeEnabled(); else await expect(go).toBeDisabled(); }
  }
  await page.unroute('**/_next/static/**/*.js*'); await expectAccessible(page);
});
