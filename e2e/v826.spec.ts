// Test round only, never merged (RAD-277, #826): forms in columns, the foot, the press that says what is missing, the leave question. Made-up data.
import type { Locator, Page } from '@playwright/test';
import { NAV } from '../apps/web/components/shell/nav.ts';
import { expect, expectAccessible, seriousA11yIssues, test } from './fixtures.ts';
import { call, main, seedSales, sql, today } from './o3.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';

let s: Awaited<ReturnType<typeof seedSales>>, cookies: Parameters<ReturnType<Page['context']>['addCookies']>[0], quoteId = '';
const N = (what: string, v: unknown) => console.log(`V826 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  s = await seedSales(browser, baseURL!);
  const keys = (await sql('select distinct permission from radcore.role_grants order by 1')).map((r) => String(r['permission']));
  await seedRole('x_forms', 'E2E every form', keys);
  const api = await apiSignIn(baseURL!, (await seedPerson('x_forms')).email);
  quoteId = (await call<{ id: string }>(api, 'post', '/sales/quotes', { partyId: s.otherId, businessDate: today, validUntil: null, notes: null, lines: [{ itemId: s.itemId, qty: '1', rate: '1000.00', discountPercent: '0' }] })).id;
  cookies = (await api.storageState()).cookies as typeof cookies;
  await api.dispose();
});
test.beforeEach(async ({ page }) => { await page.context().clearCookies(); await page.context().addCookies(cookies); await page.setViewportSize({ width: 1366, height: 768 }); });

const sideways = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const settled = async (p: Page) => {
  await expect(main(p).locator('h1').first()).toBeVisible({ timeout: 20_000 });
  await expect(p.locator('.kit-skeleton').filter({ visible: true })).toHaveCount(0, { timeout: 20_000 });
  await p.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
};
/** Answers every "leave?" question the same way until told otherwise, and keeps its words. */
function answers(page: Page) {
  const a = { yes: false, asked: [] as string[] };
  page.on('dialog', (d) => { a.asked.push(`${d.type()}:${d.message()}`); void (a.yes ? d.accept() : d.dismiss()); });
  return a;
}
const trail = (p: Page, name: string) => p.getByRole('navigation', { name: 'You are here' }).getByRole('link', { name, exact: true });
const ASK = 'confirm:Leave without saving? What you typed will be lost.';
/** Signing out in 826-5 ends the shared sign-in, so this one signs in again. */
async function fresh(p: Page) { const api = await apiSignIn(test.info().project.use.baseURL!, (await seedPerson('x_forms')).email); await p.context().clearCookies(); await p.context().addCookies((await api.storageState()).cookies as Parameters<ReturnType<Page['context']>['addCookies']>[0]); await api.dispose(); }
const avatar = (p: Page) => p.getByRole('button', { name: /^Account menu for / });
const save = (p: Page | Locator) => p.locator('.kit-form-foot button[type="submit"]').first();
const inView = (l: Locator) => l.evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1; });
/** Every box: whether a star is drawn, whether it is announced as required. The two must agree. */
const stars = (p: Page, inside = 'body') => p.evaluate((root) => [...document.querySelectorAll<HTMLElement>(`${root} .kit-field`)].filter((f) => f.checkVisibility()).map((f) => {
  const label = f.querySelector('label, legend');
  const star = [label].some((l) => l !== null && getComputedStyle(l, '::after').content.includes('*'));
  const said = f.matches('fieldset') ? (f.getAttribute('aria-describedby') ?? '').split(' ').some((id) => document.getElementById(id)?.textContent === 'Required') : f.querySelector('[aria-required="true"]') !== null;
  return { name: label?.textContent?.trim() ?? '', star, said };
}), inside);

const FORMS = ['/sales/quotes/new', '/sales/orders/new', '/sales/deliveries/new', '/sales/delivery-returns/new', '/sales/invoices/new', '/sales/invoices/new-items', '/sales/credit-notes/new', '/sales/bookings/new', '/sales/test-rides/new',
  '/sales/quick-bill', '/purchases/orders/new', '/purchases/receipts/new', '/purchases/bills/new', '/purchases/returns/new', '/stock/adjustments/new', '/stock/counts/new', '/stock/transfers/new', '/stock/job-work/new', 
  '/accounts/expenses/new', '/accounts/journal/new', '/accounts/payments/new', '/accounts/transfers/new', '/crm/leads/new', '/crm/walk-in', '/workshop/intake', '/workshop/jobs/new'];

for (const part of [0, 1, 2]) for (const [width, height] of [[1366, 768], [320, 640]] as const) test(`826-1 ${width} part ${part + 1}: every form: fits, stars, the foot, an empty press, and Cancel asks`, async ({ page }) => {
  test.setTimeout(600_000);
  const a = answers(page); const sent: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/api/') && !/preview|draft-check/.test(r.url())) sent.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  for (const at of FORMS.filter((_, i) => i % 3 === part)) try {
    a.yes = true; await page.setViewportSize({ width, height }); await page.goto(at); await settled(page); a.yes = false; a.asked.length = 0; sent.length = 0;
    const over = await sideways(page), axe = await seriousA11yIssues(page), marks = await stars(page);
    const button = main(page).locator('.kit-form-foot button[type="submit"], .kit-save-bar button').first();
    await expect(button).toBeVisible(); const shown = await inView(button), enabled = await button.isEnabled();
    N(`form ${width} ${at}`, { shown, enabled, required: marks.filter((m) => m.said).map((m) => m.name), button: await button.innerText() });
    expect.soft({ at, over, axe, shown, disagree: marks.filter((m) => m.star !== m.said) }).toEqual({ at, over: 0, axe: [], shown: true, disagree: [] });
    if (enabled) {
      await button.click(); await page.waitForTimeout(700);
      const said = await main(page).locator('[role="alert"], .kit-field-error').filter({ hasText: /\S/, visible: true }).allInnerTexts();
      N(`press ${width} ${at}`, { said, url: page.url().replace(/^.*?\d\//, '/') });
      expect.soft({ at, says: said.length > 0, sent: sent.slice(), asked: a.asked.slice() }).toEqual({ at, says: true, sent: [], asked: [] });
      // The box with the cursor isn't under the foot or the top bar.
      const covered = await page.evaluate(() => { const e = document.activeElement; if (e === null || !e.matches('input, select, textarea')) return null; const r = e.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !(hit === e || e.contains(hit) || (hit?.contains(e) ?? false)); });
      expect.soft({ at, covered }).not.toEqual({ at, covered: true });
    } else expect.soft(`${at}: the button is greyed`).toBe('');
    expect.soft({ at, after: await sideways(page) }).toEqual({ at, after: 0 });
    if (test.info().project.name !== 'webkit') await page.screenshot({ path: test.info().outputPath(`form${at.replaceAll('/', '_')}.png`) });
    const cancel = main(page).locator('a.kit-form-cancel').filter({ visible: true });
    if (at.endsWith('/new')) {
      expect.soft({ at, cancel: await cancel.count() }).toEqual({ at, cancel: 1 });
      const box = main(page).locator('.kit-form textarea, .kit-form input:not([type]), .kit-form input[type="text"], .kit-form input[type="tel"]').filter({ visible: true }).and(page.locator('[name]')).first();
      if ((await cancel.count()) === 1 && (await box.count()) === 1) {
        await box.fill('7'); await cancel.click(); await expect.poll(() => a.asked.length, { timeout: 3_000 }).toBe(1).catch(() => undefined);
        expect.soft({ at, asked: a.asked.slice(), still: page.url().endsWith(at), kept: await box.inputValue() }).toEqual({ at, asked: [ASK], still: true, kept: '7' });
        a.yes = true; a.asked.length = 0; await cancel.click(); await expect.soft(page, at).toHaveURL(new RegExp(`${at.slice(0, -4)}$`)); expect.soft({ at, asked: a.asked.slice() }).toEqual({ at, asked: [ASK] });
      } else N(`nothing to type ${at}`, { cancel: await cancel.count(), box: await box.count() });
    }
  } catch (e) { N(`form ${width} ${at}`, { FAILED: String(e).slice(0, 300) }); expect.soft(`${at} failed`).toBe(''); }
});

const HREFS = [...new Set(NAV.flatMap((n) => n.pages.map((p) => p.href)))];
for (const part of [0, 1, 2]) test(`826-2 sweep ${part + 1}: every page of the menu with the new boxes`, async ({ page, pageProblems }) => {
  test.setTimeout(600_000);
  for (const at of HREFS.filter((_, i) => i % 3 === part)) try {
    await page.setViewportSize({ width: 1366, height: 768 }); await page.goto(at); await settled(page); const wide = await sideways(page), marks = await stars(page);
    await page.setViewportSize({ width: 768, height: 900 }); const edge = await sideways(page);
    await page.setViewportSize({ width: 320, height: 640 }); const phone = await sideways(page), axe = await seriousA11yIssues(page);
    expect.soft({ at, wide, edge, phone, axe, disagree: marks.filter((m) => m.star !== m.said) }).toEqual({ at, wide: 0, edge: 0, phone: 0, axe: [], disagree: [] });
    if (pageProblems.length > 0) N(`problems ${at}`, pageProblems.slice());
  } catch (e) { N(`page ${at}`, { FAILED: String(e).slice(0, 300) }); expect.soft(`${at} failed`).toBe(''); }
});

test('826-3 New quote: three a row, then two, then one; Tab never lands under the foot; a short screen has no held foot', async ({ page }) => {
  await page.goto('/sales/quotes/new'); await settled(page);
  const columns = () => main(page).locator('form.kit-form').evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length);
  const seen: number[] = []; for (const w of [1366, 900, 320]) { await page.setViewportSize({ width: w, height: 768 }); seen.push(await columns()); } expect(seen).toEqual([3, 2, 1]);
  for (const [width, height] of [[1366, 768], [320, 640]] as const) {
    await page.setViewportSize({ width, height }); await main(page).locator('form.kit-form').getByRole('combobox').first().focus(); await page.keyboard.press('Escape'); const under: string[] = [];
    for (let i = 0; i < 25; i += 1) {
      await page.keyboard.press(test.info().project.name === 'webkit' ? 'Alt+Tab' : 'Tab'); await page.waitForTimeout(60);
      const u = await page.evaluate(() => { const e = document.activeElement as HTMLElement | null, f = document.querySelector('.kit-form-foot'); if (e === null || f === null || f.contains(e) || !e.closest('form')) return null; const r = e.getBoundingClientRect(), t = f.getBoundingClientRect(); return r.bottom > t.top + 1 && r.top < t.bottom ? (e.getAttribute('name') ?? e.textContent) : null; });
      if (u !== null) under.push(u);
    }
    expect.soft({ width, under }).toEqual({ width, under: [] });
  }
  await page.setViewportSize({ width: 1366, height: 400 }); expect(await main(page).locator('.kit-form-foot').evaluate((e) => getComputedStyle(e).position)).toBe('static'); await expectAccessible(page);
});

test('826-4 leaving New quote: links, the browser’s own question, a new tab, and what must not ask', async ({ page, context }) => {
  const a = answers(page); await page.goto('/sales/quotes/new'); await settled(page); const notes = page.getByRole('textbox', { name: 'Notes' });
  const quotes = trail(page, 'Quotes');
  // Typed and emptied again is nothing to lose.
  await notes.fill('x'); await notes.fill(''); await quotes.click(); await expect(page).toHaveURL(/\/sales\/quotes$/); expect(a.asked).toEqual([]);
  await page.goto('/sales/quotes/new'); await settled(page); await notes.fill('Half typed');
  // A new tab loses nothing.
  const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 8_000 }).catch(() => null), quotes.click({ modifiers: ['ControlOrMeta'] })]); N('ctrl+click opened a tab', tab !== null); expect(a.asked).toEqual([]); await tab?.close();
  await quotes.click(); expect(a.asked).toEqual([ASK]); await expect(notes).toHaveValue('Half typed'); await expect(page).toHaveURL(/\/new$/);
  // The keyboard's Enter on a link, and the top bar's own link.
  await quotes.focus(); await page.keyboard.press('Enter'); await expect.poll(() => a.asked.length).toBe(2); await page.locator('header .shell-apps').click(); await expect.poll(() => a.asked.length).toBe(3); await expect(notes).toHaveValue('Half typed');
  // Reload and closing the tab: the browser's own question.
  a.asked.length = 0; await page.evaluate(() => { setTimeout(() => location.reload(), 0); }); await expect.poll(() => a.asked.length, { timeout: 5_000 }).toBe(1).catch(() => undefined); N('reload asked', a.asked.slice()); expect.soft(a.asked[0] ?? '').toMatch(/^beforeunload/);
  a.asked.length = 0; await page.close({ runBeforeUnload: true }); await expect.poll(() => a.asked.length, { timeout: 5_000 }).toBe(1).catch(() => undefined); N('closing asked', a.asked.slice()); expect.soft(a.asked[0] ?? '').toMatch(/^beforeunload/);
});

test('826-5 a refused save still asks, a saved one never does; signing out doesn’t', async ({ page }) => {
  const a = answers(page); await page.goto('/sales/quotes/new'); await settled(page); const notes = page.getByRole('textbox', { name: 'Notes' });
  await notes.fill('To be saved'); await page.route('**/api/sales/quotes', (r) => (r.request().method() === 'POST' ? r.abort('aborted') : r.continue()));
  const pick = async (box: Locator, text: string) => { await box.fill(text); await page.getByRole('option').filter({ hasText: text }).first().click(); };
  await pick(page.getByRole('combobox', { name: 'Customer', exact: true }), s.OTHER);
  const line = page.getByRole('group', { name: /^Line 1\b/ }); await pick(line.getByRole('combobox', { name: 'Item' }), `Odoo part ${s.u}`); await line.getByLabel('Quantity').fill('1'); await line.getByLabel('Rate').fill('1000');
  await save(main(page)).click(); await expect(main(page).getByRole('alert').filter({ hasText: 'could not be reached' })).toBeVisible();
  await trail(page, 'Quotes').click(); expect(a.asked).toEqual([ASK]); a.asked.length = 0;
  await page.unroute('**/api/sales/quotes'); await save(main(page)).click(); await expect(page).toHaveURL(/\/sales\/quotes\/[0-9a-f-]{36}$/); await settled(page);
  await trail(page, 'Quotes').click(); await expect(page).toHaveURL(/\/sales\/quotes$/); expect(a.asked).toEqual([]);
  // Saved in place, typed again: asks again. Then signing out doesn't.
  await page.goto(`/admin/parties/${s.otherId}`); await settled(page); const city = main(page).getByLabel('City', { exact: true }); await city.fill('Nashik'); await page.getByRole('button', { name: 'Save party' }).click(); await expect(page.getByText('The party is saved').first()).toBeAttached();
  await city.fill('Nagpur'); await trail(page, 'Parties').click(); expect(a.asked).toEqual([ASK]); a.asked.length = 0;
  await avatar(page).click(); const out = page.getByRole('menuitem', { name: 'Sign out' }); await expect(out).toBeVisible(); await out.click(); await expect(page).toHaveURL(/\/sign-in/); expect(a.asked).toEqual([]);
});

for (const [size, width, height] of [['1366', 1366, 768], ['320 px', 320, 640], ['short', 1366, 400]] as const) test(`826-6 ${size}: the New party dialog`, async ({ page }) => {
  await fresh(page); await page.setViewportSize({ width, height }); await page.goto('/admin/parties'); await settled(page); await page.getByRole('button', { name: 'New party' }).click();
  const d = page.getByRole('dialog', { name: 'New party' }), submit = d.getByRole('button', { name: 'Save party' }), close = d.getByRole('button', { name: 'Close' }); await expect(d).toBeVisible();
  for (const h of ['Who', 'Tax', 'Contact and address']) await expect(d.getByRole('heading', { name: h, exact: true })).toBeAttached();
  if (test.info().project.name !== 'webkit') await page.screenshot({ path: test.info().outputPath('party-top.png') });
  if (size !== 'short') { expect(await inView(submit)).toBe(true); expect(await inView(close)).toBe(true); }
  const [name, kinds, gstin, pan] = await Promise.all([d.getByLabel('Name', { exact: true }).boundingBox(), d.getByRole('group', { name: /^Kind/ }).boundingBox().catch(() => null), d.getByLabel('GSTIN').boundingBox(), d.getByLabel('PAN').boundingBox()]);
  N(`${size} party boxes`, { dialog: await d.boundingBox(), name, kinds, gstin, pan }); expect(Math.abs(gstin!.y - pan!.y) < 2).toBe(size !== '320 px');
  const last = d.getByLabel('Shipping PIN code'); await last.focus(); N(`${size} script focus in view`, await inView(last)); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab'); await expect(last).toBeFocused(); await page.waitForTimeout(300); N(`${size} tab focus in view`, await inView(last)); expect(await inView(last)).toBe(true);
  if (size !== 'short') { expect(await inView(submit)).toBe(true); expect(await inView(close)).toBe(true); const [b, f] = [await last.boundingBox(), await submit.boundingBox()]; expect(b!.y + b!.height).toBeLessThanOrEqual(f!.y + 1); }
  if (test.info().project.name !== 'webkit') await page.screenshot({ path: test.info().outputPath('party-end.png') });
  // Shipping state is the first of its group.
  expect(await d.locator('fieldset').filter({ has: page.getByLabel('Shipping state') }).last().locator('input, select').first().getAttribute('name')).toBe('shipStateCode');
  const marks = (await stars(page)).filter((m) => m.star || m.said); N(`${size} party stars`, marks); expect(marks.every((m) => m.star && m.said)).toBe(true); expect(marks.length).toBeGreaterThanOrEqual(3);
  await submit.click(); await expect(d.locator('.kit-field-error').first()).toBeVisible(); await expect(d.getByLabel('Name', { exact: true })).toBeFocused(); expect(await inView(d.getByLabel('Name', { exact: true }))).toBe(true);
  expect(await sideways(page)).toBe(0); expect(await d.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0); await expectAccessible(page);
});

test('826-7 closing dialogs: outside click asks, one dialog at a time, and Keep it never asks', async ({ page }) => {
  test.setTimeout(90_000); await fresh(page);
  const a = answers(page); await page.goto('/admin/parties'); await settled(page); await page.getByRole('button', { name: 'New party' }).click();
  const d = page.getByRole('dialog', { name: 'New party' }); await d.getByLabel('Name', { exact: true }).fill('Half typed'); await page.mouse.click(5, 300); await expect.poll(() => a.asked.length).toBe(1); await expect(d.getByLabel('Name', { exact: true })).toHaveValue('Half typed');
  a.yes = true; await page.keyboard.press('Escape'); await expect(d).toBeHidden(); expect(a.asked).toEqual([ASK, ASK]); a.asked.length = 0;
  // It opens empty again, and nothing is asked of it.
  await page.getByRole('button', { name: 'New party' }).click(); await expect(d.getByLabel('Name', { exact: true })).toHaveValue(''); await page.keyboard.press('Escape'); await expect(d).toBeHidden(); expect(a.asked).toEqual([]);
  // A dialog over a half-filled page: only the dialog's own typing counts.
  a.yes = false; await page.goto('/sales/quotes/new'); await settled(page); await page.getByRole('textbox', { name: 'Notes' }).fill('Under it'); const who = page.getByRole('combobox', { name: 'Customer', exact: true });
  await who.fill('zz nobody'); await page.getByRole('option', { name: 'Create and edit…' }).click(); const over = page.getByRole('dialog'); await expect(over).toBeVisible(); a.asked.length = 0;
  await page.keyboard.press('Escape'); N('untouched dialog over a typed page asked', a.asked.slice()); if (await over.isVisible()) { a.yes = true; await page.keyboard.press('Escape'); } await expect(over).toBeHidden(); expect(a.asked).toEqual([]);
  await expect(page.getByRole('textbox', { name: 'Notes' })).toHaveValue('Under it'); a.yes = true;
  // Keep it: a reason typed, no question; Escape does ask.
  await page.goto(`/sales/invoices/${s.open.id}`); await settled(page); a.yes = false; a.asked.length = 0; const cancel = main(page).getByRole('button', { name: 'Cancel the invoice' });
  if (!(await cancel.isVisible())) await main(page).getByRole('button', { name: /More/ }).first().click(); await page.getByRole('button', { name: 'Cancel the invoice' }).or(page.getByRole('menuitem', { name: 'Cancel the invoice' })).first().click();
  const r = page.getByRole('dialog'); await r.getByLabel('Reason').fill('A made-up reason');
  await page.keyboard.press('Escape'); await expect.poll(() => a.asked.length).toBe(1); await r.getByRole('button', { name: 'Close' }).click(); await expect.poll(() => a.asked.length).toBe(2); await page.mouse.click(5, 300); await expect.poll(() => a.asked.length).toBe(3);
  await expect(r.getByLabel('Reason')).toHaveValue('A made-up reason'); await r.getByRole('button', { name: 'Keep it' }).click(); await expect(r).toBeHidden(); expect(a.asked).toEqual([ASK, ASK, ASK]);
  // Nothing was cancelled, and the dialog comes back empty.
  await expect(main(page).getByText('Cancelled', { exact: true })).toHaveCount(0);
});

test('826-8 filters never ask: journal, day book, changes, GST rates', async ({ page }) => { await fresh(page);
  const a = answers(page);
  for (const at of ['/accounts/journal', '/accounts/reports/day-book', '/admin/audit', '/admin/gst-rates']) {
    await page.goto(at); await settled(page); const box = main(page).locator('.kit-form input[type="date"], .kit-form input[type="month"], .kit-form input').filter({ visible: true }).first();
    if ((await box.count()) === 0) { N(`no filter box ${at}`, true); continue; }
    const type = await box.getAttribute('type'); await box.fill(type === 'date' ? '2026-04-02' : type === 'month' ? '2026-04' : '9503'); await page.locator('header .shell-apps').click(); await expect.soft(page, at).not.toHaveURL(new RegExp(`${at}$`)); expect.soft({ at, asked: a.asked.slice() }).toEqual({ at, asked: [] }); a.asked.length = 0;
  }
});

test('826-9 a button that needs a choice says which, and goes quiet once chosen; the Search window', async ({ page }) => { await fresh(page); // 826-5 signed the shared person out
  await page.goto('/sales/deliveries/new'); await settled(page); const before = await main(page).locator('.kit-form-alert').filter({ hasText: /\S/ }).count(); expect(before).toBe(0);
  const add = main(page).locator('.kit-form button[type="button"]').filter({ hasText: 'Add its lines' }).first(); await expect(add).toBeEnabled(); await add.click(); await expect(main(page).getByRole('alert').filter({ hasText: /Choose from .* first\./ })).toBeVisible(); await expect(add).toBeFocused(); await expectAccessible(page);
  await page.locator('.shell-search').click(); const d = page.getByRole('dialog'); const box = d.getByRole('searchbox'); await expect(box).toBeVisible(); await box.fill(s.DEALER); await expect(d.locator('.find-hits').getByRole('link').first()).toBeVisible(); await expectAccessible(page);
  const a = answers(page); await page.keyboard.press('Escape'); await expect(d).toBeHidden(); expect(a.asked).toEqual([]);
  await page.setViewportSize({ width: 320, height: 640 }); await page.goto(`/sales/quotes/${quoteId}/edit`); await settled(page); expect(await sideways(page)).toBe(0); expect(await inView(save(main(page)))).toBe(true); await expect(main(page).locator('a.kit-form-cancel')).toHaveCount(0);
});

for (const [size, width, height] of [['1366', 1366, 768], ['320 px', 320, 640]] as const) test(`826-10 ${size}: an employee's Edit form`, async ({ page, baseURL }) => {
  const code = `F${size.slice(0, 2)}${s.u}${test.info().project.name.slice(0, 1).toUpperCase()}`; await page.setViewportSize({ width, height }); const a = answers(page); const sent: string[] = [];
  const { id } = await (async () => { const api = await apiSignIn(baseURL!, (await seedPerson('x_forms')).email); const made = await call<{ id: string }>(api, 'post', '/hr/employees', { code, name: `Asha ${code}`, phone: '9000012345', designation: 'Mechanic', joinedOn: '2024-04-01' }); await api.dispose(); return made; })();
  page.on('request', (r) => { if (r.method() === 'PATCH') sent.push(r.url()); });
  await page.goto(`/hr/employees/${id}`); await settled(page); const edit = main(page).getByRole('button', { name: 'Edit', exact: true }), d = page.getByRole('dialog'), name = d.getByLabel('Name', { exact: true }), submit = d.getByRole('button', { name: 'Save changes' });
  // Filled in from the start, so closing it untouched never asks, whichever way.
  for (const close of [() => page.keyboard.press('Escape'), () => d.getByRole('button', { name: 'Close' }).click(), () => d.getByRole('button', { name: 'Cancel' }).click(), () => page.mouse.click(3, height / 2)]) { await edit.click(); await expect(name).toHaveValue(`Asha ${code}`); await close(); await expect(d).toBeHidden(); await expect(edit).toBeFocused(); }
  expect(a.asked).toEqual([]);
  await edit.click(); const marks = (await stars(page, '[role="dialog"]')).filter((m) => m.star || m.said); N(`${size} employee stars`, marks); expect(marks.map((m) => m.name.replace(/\s*\*$/, ''))).toEqual(['Employee code', 'Name']); expect(marks.every((m) => m.star && m.said)).toBe(true);
  expect(await inView(submit)).toBe(true); expect(await sideways(page)).toBe(0); expect(await d.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0); await expectAccessible(page);
  // Two wrong fields: the cursor goes to the first, in view.
  await d.getByLabel('Phone').fill('12'); await name.fill(''); await submit.click(); await expect(d.locator('.kit-field-error').first()).toBeVisible(); await expect(name).toBeFocused(); expect(await inView(name)).toBe(true); expect(sent).toEqual([]);
  await page.keyboard.press('Escape'); await expect.poll(() => a.asked.length).toBe(1); await d.getByRole('button', { name: 'Close' }).click(); await d.getByRole('button', { name: 'Cancel' }).click(); await page.mouse.click(3, height / 2); await expect.poll(() => a.asked.length).toBe(4); await expect(d).toBeVisible(); a.asked.length = 0;
  await name.fill(`Bina ${code}`); await d.getByLabel('Phone').fill('9000022222'); await submit.click(); await expect(d).toBeHidden(); await expect(main(page).locator('h1')).toContainText(`Bina ${code}`); expect(sent).toHaveLength(1); await expect(edit).toBeFocused();
  await page.locator('header .shell-apps').click(); await expect(page).not.toHaveURL(/hr.employees/); expect(a.asked).toEqual([]);
});

test('826-11 dark, chosen in the app: every form and the New party dialog', async ({ page }) => {
  test.setTimeout(600_000); await page.goto('/'); await avatar(page).click(); await page.getByRole('menuitemradio', { name: 'Dark' }).click(); await page.keyboard.press('Escape');
  for (const at of FORMS) for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: 768 }); await page.goto(at); await settled(page);
    const look = await page.evaluate(() => ({ theme: document.documentElement.dataset['theme'], scheme: getComputedStyle(document.documentElement).colorScheme })); expect.soft({ at, ...look }).toEqual({ at, theme: 'dark', scheme: 'dark' });
    expect.soft({ at, width, axe: await seriousA11yIssues(page) }).toEqual({ at, width, axe: [] });
    if (at === '/sales/quotes/new' && test.info().project.name !== 'webkit') await page.screenshot({ path: test.info().outputPath(`dark-${width}.png`) });
  }
  await page.goto('/admin/parties'); await settled(page); await page.getByRole('button', { name: 'New party' }).click(); const d = page.getByRole('dialog'); await d.getByRole('button', { name: 'Save party' }).click(); await expect(d.locator('.kit-field-error').first()).toBeVisible(); await expectAccessible(page);
  if (test.info().project.name !== 'webkit') await page.screenshot({ path: test.info().outputPath('dark-party.png') });
});

for (const [size, width, height] of [['1366', 1366, 768], ['320 px', 320, 640]] as const) test(`826-12 ${size}: an empty Save on every form speaks plainly and puts the cursor on something`, async ({ page }) => {
  test.setTimeout(400_000); const sent: string[] = []; page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/api/') && !/preview|draft-check/.test(r.url())) sent.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  await page.setViewportSize({ width, height });
  for (const at of FORMS) try {
    await page.goto(at); await settled(page); const button = main(page).locator('.kit-form-foot button[type="submit"], .kit-save-bar button').first(); await expect(button, `${at}: Save becomes available`).toBeEnabled({ timeout: 10_000 }); await button.click(); await page.waitForTimeout(700);
    const said = await main(page).locator('[role="alert"], .kit-field-error').filter({ hasText: /\S/, visible: true }).allInnerTexts();
    const cursor = await page.evaluate(() => { const e = document.activeElement as HTMLElement; const r = e.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const boxes = [...document.querySelectorAll<HTMLElement>('#main .kit-form :is(input, select, textarea)')].filter((b) => b.checkVisibility()); const bad = boxes.filter((b) => b.getAttribute('aria-invalid') === 'true');
      return { on: `${e.tagName} ${((e as HTMLInputElement).labels?.[0]?.textContent ?? e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40)}`, clear: r.top >= 0 && r.bottom <= innerHeight + 1 && (hit === e || e.contains(hit)), first: bad.length === 0 ? 'none marked' : bad[0] === e || (bad[0]!.closest('fieldset, .kit-field')?.contains(e) ?? false), box: e.matches('input, select, textarea') }; });
    N(`empty ${size} ${at}`, { said, cursor }); expect.soft(said.length, at).toBeGreaterThan(0); expect.soft(said.join(' | '), at).not.toMatch(/cannot save|report it|Too small|Too big|expected|Invalid|[a-z][A-Z][a-z]+:|\bstring\b/); expect.soft(sent.splice(0), at).toEqual([]);
    if (cursor.box) { expect.soft({ at, clear: cursor.clear }).toEqual({ at, clear: true }); expect.soft({ at, first: cursor.first }).not.toEqual({ at, first: false }); } expect.soft({ at, over: await sideways(page) }).toEqual({ at, over: 0 });
  } catch (e) { N(`empty ${size} ${at}`, { FAILED: String(e).slice(0, 300) }); expect.soft(`${at} failed`).toBe(''); }
});
test('826-13 pages with groups narrow with the window: a laptop to a phone, a phone and a tablet turned', async ({ page }) => {
  test.setTimeout(300_000);
  for (const at of ['/sales/invoices/new-items', '/crm/walk-in', '/workshop/intake', '/accounts/journal/new', '/accounts/bank', `/admin/parties/${s.otherId}`, '/admin/roles/sales']) { const got: Record<string, number> = {};
    for (const [name, from, to] of [['laptop to phone', [1280, 720], [320, 640]], ['phone turned', [844, 390], [390, 844]], ['tablet turned', [1180, 820], [820, 1180]]] as const) { await page.setViewportSize({ width: from[0], height: from[1] }); await page.goto(at); await settled(page); await page.setViewportSize({ width: to[0], height: to[1] }); await page.waitForTimeout(400); got[name] = await sideways(page); }
    N(`narrowed ${at.replace(s.otherId, ':id')}`, got); if (!at.startsWith('/admin/roles')) expect.soft({ at, ...got }).toEqual({ at, 'laptop to phone': 0, 'phone turned': 0, 'tablet turned': 0 }); }
  await page.setViewportSize({ width: 1280, height: 720 }); await page.goto('/admin/parties'); await settled(page); await page.getByRole('button', { name: 'New party' }).click(); const d = page.getByRole('dialog', { name: 'New party' }); await expect(d).toBeVisible(); await page.setViewportSize({ width: 320, height: 640 }); await page.waitForTimeout(400);
  const party = { page: await sideways(page), dialog: await d.evaluate((e) => Math.max(...[e, ...e.querySelectorAll('form')].map((x) => x.scrollWidth - x.clientWidth))) }; N('narrowed New party (chip group)', party); expect(party).toEqual({ page: 0, dialog: 0 });
});
