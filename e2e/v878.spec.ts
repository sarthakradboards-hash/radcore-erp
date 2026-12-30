// Test round only, never merged (RAD-277, #878): what a screen says when its read is refused, fails, or finds nothing. Made-up data.
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, seriousA11yIssues, test } from './fixtures.ts';
import { call, main, seedSales, sql, today } from './o3.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';

test.use({ expectedStatuses: [403, 404, 500], actionTimeout: 20_000 });
const N = (what: string, v: unknown) => console.log(`V878 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const REFUSED = 'You can’t see this. Ask an admin if you need to.', DOWN = 'RadCore could not answer. Try again, and if it keeps happening, tell your admin.', OFF = 'RadCore could not be reached. Check the connection, then try again.';
/** A permission's code as people must never see it: two lower-case words with a colon and no space. */
const CODE = /\b[a-z][a-z_]+:[a-z][a-z_]+\b/g;
const app = new URL('../apps/web/app/(app)/', import.meta.url);
const pages = (readdirSync(app, { recursive: true }) as string[]).map((p) => p.replaceAll('\\', '/')).filter((p) => /(^|\/)page\.tsx$/.test(p)).map((p) => `/${p.replace(/\/?page\.tsx$/, '')}`).sort();
const fixed = pages.filter((p) => !p.includes('['));
const records = pages.filter((p) => p.includes('[')).map((p) => p.replace('[date]', '2026-11-30').replace('[type]', 'invoice').replace('[key]', 'no_such_role').replace(/\[\w+\]/g, 'e2e0e2e0-0000-4000-8000-000000000878'));
const sideways = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const settled = async (p: Page) => { await expect(main(p)).toBeVisible({ timeout: 20_000 }); await expect(p.locator('.kit-skeleton, .page-state[aria-busy]').filter({ visible: true })).toHaveCount(0, { timeout: 25_000 }); await p.waitForLoadState('networkidle', { timeout: 6_000 }).catch(() => undefined); };
type Cookies = Parameters<ReturnType<Page['context']>['addCookies']>[0];
let all: Cookies, none: Cookies, order = '', quote = '';
const signedIn = async (base: string, role: string): Promise<Cookies> => { const a = await apiSignIn(base, (await seedPerson(role)).email); const c = (await a.storageState()).cookies as Cookies; await a.dispose(); return c; };
// One pair of roles per worker, so two workers never reset each other's rights.
const own = 'abcdefghij'[Number(process.env['TEST_PARALLEL_INDEX'] ?? 0)], ALL = `x_state_all_${own}`, NONE = `x_state_none_${own}`;
test.beforeAll(async ({ baseURL }) => {
  test.setTimeout(240_000);
  await seedRole(ALL, `E2E ${ALL}`, (await sql('select distinct permission from radcore.role_grants order by 1')).map((r) => String(r['permission'])));
  await seedRole(NONE, `E2E ${NONE}`, ['session:read']);
  all = await signedIn(baseURL!, ALL); none = await signedIn(baseURL!, NONE);
});
const seedDocs = async (browser: Parameters<typeof seedSales>[0], base: string) => {
  if (order !== '') return;
  const s = await seedSales(browser, base), a = await apiSignIn(base, (await seedPerson(ALL)).email);
  const partyId = (await call<{ id: string }>(a, 'post', '/parties', { name: `State party ${randomUUID().slice(0, 8)}`, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '7 State Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id;
  await call(a, 'put', `/parties/${partyId}/credit`, { id: partyId, creditDays: 5, creditLimit: '1000000.00', reason: 'E2E: terms' });
  const priceListId = String((await sql(`select price_list_id from radcore.party_price_lists where party_id = '${s.dealerId}'`))[0]!['price_list_id']);
  await call(a, 'put', `/sales/party-price-lists/${partyId}`, { partyId, priceListId, reason: 'E2E: price list' });
  const line = [{ itemId: s.itemId, qty: '1', rate: '1000.00', discountPercent: '0' }];
  quote = (await call<{ id: string }>(a, 'post', '/sales/quotes', { partyId, businessDate: today, validUntil: null, notes: null, lines: line })).id;
  order = (await call<{ id: string }>(a, 'post', '/sales/orders', { partyId, businessDate: today, notes: null, lines: line })).id;
  // A confirmed order may still be edited; a cancelled one may not.
  await call(a, 'post', `/sales/orders/${order}/confirm`, { id: order }); await call(a, 'post', `/sales/orders/${order}/cancel`, { id: order, reason: 'E2E: no longer needed' }); await a.dispose();
};
const as = async (p: Page, who: Cookies) => { await p.context().clearCookies(); await p.context().addCookies(who); };
/** Every read the page makes fails this way, but the session's own. */
async function fail(p: Page) {
  const g = { mode: 'open' as 'open' | 'down' | 'off' | 'refused' };
  await p.route((u) => u.pathname.startsWith('/api/') && u.pathname !== '/api/me', async (r) => {
    if (g.mode === 'open' || r.request().method() !== 'GET') return r.continue();
    if (g.mode === 'off') return r.abort('aborted');
    return r.fulfill(g.mode === 'down' ? { status: 500, json: { code: 'internal', message: 'boom purchasing:read', issues: [], requestId: 'x' } } : { status: 403, json: { code: 'forbidden', message: 'needs sales:read', issues: [], requestId: 'x' } });
  });
  return g;
}
/** What is wrong with a screen whose reads did not come. */
async function look(p: Page, path: string, mode: 'refused' | 'down' | 'gone') {
  const bad: string[] = [];
  await p.goto(path); await settled(p).catch((e) => { bad.push(`still loading: ${String(e).slice(0, 90)}`); });
  // A failed read is tried twice more, 1 s and 2 s apart, before the screen says so.
  if (mode === 'down') { await main(p).getByRole('alert').first().waitFor({ timeout: 8_000 }).catch(() => undefined); await p.waitForTimeout(400); }
  const text = await main(p).innerText(), at = new URL(p.url()).pathname, again = await main(p).getByRole('button', { name: 'Try again' }).filter({ visible: true }).count();
  if (at !== path) bad.push(`went to ${at}`);
  if (text.trim().length < 20) bad.push(`almost empty: "${text.trim()}"`);
  if (/Something went wrong/.test(text)) bad.push('the screen broke');
  if (/boom|needs sales:read/.test(text)) bad.push('shows the server’s own words');
  const codes = [...new Set(text.match(CODE) ?? [])]; if (codes.length > 0) bad.push(`codes: ${codes.slice(0, 4).join(', ')}`);
  if (mode === 'down' && /\/edit$/.test(path) && again === 0) bad.push('an edit page with no Try again');
  if (mode === 'refused' && again > 0) bad.push(`Try again on a refusal (${again})`);
  if (mode === 'refused' && /could not be reached|check the connection/i.test(text)) bad.push('a refusal blamed on the connection');
  if (mode === 'down' && /can’t see this|can’t open this/.test(text)) bad.push('a server fault called a refusal');
  if (mode === 'down' && /could not be reached|check the connection/i.test(text)) bad.push('a server fault blamed on the connection');
  if (await p.getByRole('navigation', { name: 'Main menu' }).count() === 0) bad.push('no top bar');
  const over = await sideways(p); if (over > 0) bad.push(`sideways ${over}px`);
  const h1 = await main(p).locator('h1').filter({ visible: true }).count(); if (h1 !== 1) bad.push(`h1 x${h1}`);
  return { bad, again, alert: (await main(p).getByRole('alert').allInnerTexts()).map((a) => a.replace(/\s+/g, ' ').slice(0, 110)) };
}
const parts = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
for (const [mode, list] of [['refused', [...fixed, ...records]], ['down', [...fixed, ...records]], ['gone', records]] as const) for (const [i, some] of parts([...list], 16).entries()) test(`878-sweep ${mode} ${i + 1}: ${some[0]} on`, async ({ page, pageProblems }) => {
  test.setTimeout(480_000); await page.setViewportSize({ width: 320, height: 640 }); await as(page, mode === 'refused' ? none : all); const g = await fail(page); if (mode === 'down') g.mode = 'down';
  const found: string[] = [];
  for (const path of some) { const r = await look(page, path, mode); N(`${mode} ${path}`, r); if (r.bad.length > 0) found.push(`${path}: ${r.bad.join('; ')}`); }
  if (pageProblems.length > 0) { N(`${mode} ${i + 1} problems`, pageProblems.slice(0, 8)); }
  expect(found).toEqual([]);
});

const again = (p: Page) => main(p).getByRole('button', { name: 'Try again' });
test('878-1 a record: refused, server down, not reached, not there, then back again', async ({ page, browser, baseURL }) => {
  test.setTimeout(300_000); await seedDocs(browser, baseURL!); await as(page, all); const g = await fail(page); const path = `/sales/quotes/${quote}`;
  for (const [mode, title, words] of [['refused', 'You can’t open this', REFUSED], ['down', 'This could not be opened', DOWN], ['off', 'This could not be opened', OFF]] as const) for (const width of [1366, 320]) for (const dark of [false, true]) {
    await page.setViewportSize({ width, height: 700 }); await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' }); g.mode = mode; await page.goto(path);
    await expect(main(page).getByRole('heading', { level: 1, name: title })).toBeVisible({ timeout: 20_000 }); await expect(main(page).getByRole('alert')).toHaveText(words); await expect(again(page)).toHaveCount(mode === 'refused' ? 0 : 1);
    expect(await sideways(page)).toBeLessThanOrEqual(0); expect((await seriousA11yIssues(page)).map(String)).toEqual([]);
    const small = await main(page).locator('.page-state-action').locator('a, button').evaluateAll((es) => es.map((e) => [e.textContent, Math.round(e.getBoundingClientRect().height)])); N(`${mode} ${width} ${dark ? 'dark' : 'light'} ways on`, small);
  }
  // The last one is "not reached": Try again by keyboard brings the record.
  g.mode = 'open'; await again(page).focus(); await page.keyboard.press('Enter'); await expect(again(page)).toHaveCount(0); await expect(main(page).getByRole('alert')).toHaveCount(0); await expect(main(page)).toContainText('1,000.00');
  N('focus after Try again on a record', await page.evaluate(() => document.activeElement?.tagName));
  await page.goto(`/sales/quotes/${randomUUID()}`); await expect(main(page).getByRole('alert')).toBeVisible(); N('a record that is not there', await main(page).innerText()); await expect(main(page)).not.toContainText('could not be reached'); await expect(main(page)).not.toContainText(DOWN);
  g.mode = 'refused'; await page.goto(path); const home = main(page).locator('.page-state-action a').first(); N('way on from a refusal', await home.innerText()); await home.focus(); await page.keyboard.press('Enter'); await expect.poll(() => new URL(page.url()).pathname).not.toBe(path);
});
test('878-2 a list: refused, server down, not reached', async ({ page }) => {
  await as(page, all); const g = await fail(page);
  for (const [mode, words, none] of [['refused', REFUSED, 'connection'], ['down', 'The list could not be loaded. ' + DOWN, 'connection'], ['off', 'The list could not be loaded. Check the connection, then try again.', 'admin']] as const) {
    g.mode = mode; await page.setViewportSize({ width: 320, height: 640 }); await page.goto('/purchases/orders'); const said = main(page).getByRole('alert').first(); await expect(said).toContainText(words, { timeout: 20_000 }); await expect(said).not.toContainText(none); await expect(again(page)).toHaveCount(mode === 'refused' ? 0 : 1); expect(await sideways(page)).toBeLessThanOrEqual(0); await expectAccessible(page);
  }
  g.mode = 'open'; await again(page).focus(); await page.keyboard.press('Enter'); await expect(main(page).getByRole('alert')).toHaveCount(0); N('focus after Try again on a list', await page.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.getAttribute('aria-label') ?? ''}`)); expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
});
test('878-3 no longer editable; an edit page whose record fails offers Try again', async ({ page, browser, baseURL }) => {
  test.setTimeout(240_000); await seedDocs(browser, baseURL!); await as(page, all); const g = await fail(page); await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`/sales/orders/${order}/edit`); await expect(main(page).getByRole('heading', { level: 1, name: 'This can no longer be edited' })).toBeVisible(); await expectAccessible(page); await main(page).locator('.page-state-action a').first().click(); await expect.poll(() => new URL(page.url()).pathname).toBe(`/sales/orders/${order}`); await settled(page);
  g.mode = 'down'; await page.goto(`/sales/quotes/${quote}/edit`); await expect(again(page)).toHaveCount(1, { timeout: 20_000 }); await expect(main(page)).toContainText(DOWN); g.mode = 'open'; await again(page).focus(); await page.keyboard.press('Enter'); await expect(main(page).locator('.kit-form')).toBeVisible(); await expect(again(page)).toHaveCount(0);
});
test('878-4 an unknown address, a broken screen, the bell, and New journal’s folded list', async ({ page, pageProblems }) => {
  await as(page, all); await page.setViewportSize({ width: 320, height: 640 });
  const r = await page.goto('/no-such-screen'); expect(r?.status()).toBe(404); await expect(page.locator('main h1')).toHaveCount(1); expect(await sideways(page)).toBeLessThanOrEqual(0); await expectAccessible(page); N('unknown address', await page.locator('main').innerText()); const edge = await page.locator('.page-state').evaluate((e) => { const b = e.getBoundingClientRect(); return [b.left, innerWidth - b.right]; }); N('card’s edges at 320', edge); expect(Math.min(...edge)).toBeGreaterThanOrEqual(15);
  await page.locator('main a').first().focus(); await page.keyboard.press('Enter'); await expect.poll(() => new URL(page.url()).pathname).toBe('/');
  await page.goto('/accounts/journal/new'); await settled(page); const why = page.getByText('Why isn’t an account offered?'); await expect(why).toBeVisible(); await expect(page.locator('details p').first()).toBeHidden(); await why.focus(); await page.keyboard.press('Enter'); await expect(page.locator('details p').first()).toBeVisible(); expect(await sideways(page)).toBeLessThanOrEqual(0); await expectAccessible(page);
  const g = await fail(page); g.mode = 'off'; await page.goto('/sales/quotes'); await page.getByRole('button', { name: /notification/i }).first().click(); await expect(page.getByText('RadCore could not be reached').first()).toBeVisible({ timeout: 20_000 }); g.mode = 'open';
  await page.unrouteAll({ behavior: 'ignoreErrors' }); let broken = true; await page.route(/\/api\/sales\/quotes\/[0-9a-f-]{36}/, (x) => broken ? x.fulfill({ json: {} }) : x.continue()); await page.goto(`/sales/quotes/${randomUUID()}`); const h = page.getByRole('heading', { name: 'Something went wrong' }); await expect(h).toBeVisible(); await expect(h).toBeFocused(); await expect(page.getByRole('navigation', { name: 'Main menu' })).toHaveCount(1); await expect(page.locator('main')).toHaveCount(1); await expectAccessible(page);
  N('a broken screen logged', pageProblems.map((x) => x.slice(0, 90)).slice(0, 5)); pageProblems.length = 0; broken = false; await again(page).click(); await page.waitForTimeout(1500); N('after Try again on a broken screen', (await main(page).innerText()).slice(0, 160)); await page.locator('header .shell-apps').click(); await expect.poll(() => new URL(page.url()).pathname).toBe('/'); pageProblems.length = 0;
});
// The eight pages f6cac205 changed: refused, server down, then Try again by keyboard, which here finds no such record.
const GONE = 'e2e0e2e0-0000-4000-8000-000000000878';
test('878-5 the edit and lead pages: refused, server down, and Try again by keyboard', async ({ page }) => {
  test.setTimeout(300_000); await as(page, all); const g = await fail(page); await page.setViewportSize({ width: 320, height: 640 });
  for (const path of [`/accounts/expenses/${GONE}/edit`, `/purchases/bills/${GONE}/edit`, `/purchases/orders/${GONE}/edit`, `/purchases/returns/${GONE}/edit`, `/stock/adjustments/${GONE}/edit`, `/stock/counts/${GONE}/edit`, `/crm/leads/${GONE}`, `/crm/leads/${GONE}/quote`]) {
    const said = main(page).getByRole('alert'), h1 = main(page).getByRole('heading', { level: 1 });
    g.mode = 'refused'; await page.goto(path); await expect(said, path).toHaveText(REFUSED, { timeout: 20_000 }); await expect(h1).toHaveText('You can’t open this'); await expect(again(page)).toHaveCount(0); await expect(main(page).locator('.page-state-action a').first()).toBeVisible();
    g.mode = 'down'; await page.goto(path); await expect(said, path).toHaveText(DOWN, { timeout: 20_000 }); await expect(h1).toHaveText('This could not be opened'); await expect(again(page)).toHaveCount(1); expect(await sideways(page)).toBeLessThanOrEqual(0); await expectAccessible(page);
    g.mode = 'open'; await again(page).focus(); await page.keyboard.press('Enter'); await expect(said, path).not.toHaveText(DOWN, { timeout: 20_000 }); await expect(said).toBeVisible(); N(`${path} after Try again`, [await said.innerText(), await page.evaluate(() => document.activeElement?.tagName)]);
  }
});

/** The page reads again, as when a person comes back to the tab, and every read fails until told otherwise. */
const reread = async (page: Page, path: string, mode: 'off' | 'down' | 'refused', g: { mode: string }) => {
  let failed = 0; const count = (r: { url(): string; method(): string }) => { if (r.method() === 'GET' && new URL(r.url()).pathname === path) failed += 1; }; page.on('request', count);
  g.mode = mode; await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange'))); await expect.poll(() => failed, { timeout: 20_000 }).toBeGreaterThanOrEqual(mode === 'refused' ? 1 : 3); await page.waitForTimeout(700); page.off('request', count); g.mode = 'open';
};
test('878-6 typing, and a lead on screen, survive a re-read that fails', async ({ page, browser, baseURL }) => {
  test.setTimeout(300_000); const s = await seedSales(browser, baseURL!), a = await apiSignIn(baseURL!, (await seedPerson(ALL)).email); const line = [{ itemId: s.itemId, qty: '1', rate: '1000.00', discountPercent: '0' }];
  const so = (await call<{ id: string }>(a, 'post', '/sales/orders', { partyId: s.otherId, businessDate: today, notes: null, lines: line })).id;
  const po = (await call<{ id: string }>(a, 'post', '/purchasing/orders', { supplierId: s.supplierId, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId: s.itemId, qty: '1', rate: '100' }] })).id;
  const phone = `98${String(Date.now()).slice(-8)}`, lead = (await call<{ id: string }>(a, 'post', '/leads', { phone, name: 'Reread lead', source: 'manual' })).id; await a.dispose();
  await as(page, all); const g = await fail(page); await page.setViewportSize({ width: 320, height: 640 });
  for (const [path, api] of [[`/sales/orders/${so}/edit`, `/api/sales/orders/${so}`], [`/purchases/orders/${po}/edit`, `/api/purchasing/orders/${po}`]] as const) {
    await page.goto(path); const notes = main(page).getByRole('textbox', { name: 'Notes', exact: true }); await notes.click(); await page.keyboard.type('Half typed');
    for (const mode of ['off', 'down', 'refused'] as const) { await reread(page, api, mode, g); await expect(notes, `${path} ${mode}`).toHaveValue('Half typed'); await expect(notes).toBeFocused(); await expect(main(page).locator('.page-state')).toHaveCount(0); }
    N(`${path.split('/')[1]} order keeps its typing`, true);
  }
  await page.goto(`/crm/leads/${lead}`); await settled(page); const h1 = await main(page).getByRole('heading', { level: 1 }).innerText(); for (const mode of ['off', 'down', 'refused'] as const) { await reread(page, `/api/leads/${lead}`, mode, g); await expect(main(page).getByRole('heading', { level: 1 }), mode).toHaveText(h1); await expect(main(page).locator('.page-state')).toHaveCount(0); }
});
test('878-7 the employee page, the ledger and the cash book', async ({ page }) => {
  test.setTimeout(240_000); await as(page, all); const g = await fail(page); await page.setViewportSize({ width: 320, height: 640 });
  for (const path of [`/hr/employees/${GONE}`, '/accounts/reports/ledger', '/accounts/reports/cash-book']) {
    const said = main(page).getByRole('alert').first();
    g.mode = 'refused'; await page.goto(path); await expect(said, path).toContainText(REFUSED, { timeout: 20_000 }); await expect(again(page)).toHaveCount(0);
    g.mode = 'down'; await page.goto(path); await expect(said, path).toContainText(DOWN, { timeout: 20_000 }); await expect(again(page)).toHaveCount(1); expect(await sideways(page)).toBeLessThanOrEqual(0); N(`${path} headings when it fails`, await main(page).getByRole('heading').allInnerTexts()); expect((await seriousA11yIssues(page)).map(String)).toEqual([]);
    g.mode = 'open'; await again(page).focus(); await page.keyboard.press('Enter'); await expect(main(page).getByText(DOWN)).toHaveCount(0, { timeout: 20_000 }); await settled(page); N(`${path} after Try again`, (await main(page).innerText()).slice(0, 200));
  }
});
