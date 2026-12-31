// Test round only, never merged (radcore-erp#1029): the default price list on Settings, against the real server. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { as, btn, call, focused, sql } from './o3.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] } });
test.describe.configure({ mode: 'serial', timeout: 180_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), KEY = 'sales.default_price_list', NAME = 'Default price list';
const say = (what: string, v: unknown) => console.log(`O1029 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const A = `L first ${u}`, B = `L second ${u}`, C = `L old and long, for the wholesale customers in the northern region ${u}`;
let api: APIRequestContext, a = '', b = '', c = '';
test.beforeAll(async ({ baseURL }) => { api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `L setup ${u}` })).email); const list = async (name: string) => (await call<{ id: string }>(api, 'post', '/price-lists', { name, taxInclusive: true })).id; a = await list(A); b = await list(B); c = await list(C); });
test.afterAll(async () => { await api.put(`/api/settings/${KEY}`, { data: { value: null, reason: 'E2E: back' }, headers: { 'idempotency-key': randomUUID() } }); await api.dispose(); });
const set = (value: string | null) => call(api, 'put', `/settings/${KEY}`, { value, reason: 'E2E: start' });
const now = async () => (await sql('select value from radcore.settings where key = $1', [KEY]))[0]?.['value'] ?? null;
const d = (p: Page) => p.getByRole('dialog'), box = (p: Page) => d(p).getByRole('combobox', { name: NAME }), why = (p: Page) => d(p).getByRole('textbox', { name: 'Reason' });
const row = (p: Page) => p.getByRole('row').filter({ has: p.getByText(NAME, { exact: true }) });
const act = async (p: Page, what: string) => { await btn(p, `Actions for ${NAME}`).click(); await p.getByRole('menuitem', { name: what }).click(); await expect(d(p)).toBeVisible(); };
const save = async (p: Page, reason: string) => { await why(p).fill(reason); await d(p).getByRole('button', { name: 'Save the setting' }).click(); await expect(d(p)).toHaveCount(0); };
const last = async () => (await sql(`select after ->> 'value' v from radcore.audit_log where table_name = 'settings' and after ->> 'key' = $1 order by id desc limit 1`, [KEY]).catch((e: Error) => [{ v: e.message }]))[0];
const wrong = (p: Page) => p.evaluate(() => {
  const out: string[] = [], over = document.documentElement.scrollWidth - document.documentElement.clientWidth; if (over > 0) out.push(`page scrolls sideways by ${over}`);
  const name = (e: Element) => `${e.tagName} "${(e.textContent ?? '').trim().slice(0, 40)}"`;
  for (const b of document.querySelectorAll('.kit-table-scroll')) if (b.scrollWidth > b.clientWidth + 1) out.push(`a table swipes sideways ${b.scrollWidth}/${b.clientWidth}`);
  const root = document.querySelector('[role=dialog]') ?? document.querySelector('#main')!, edge = root.getBoundingClientRect();
  const leaf = [...root.querySelectorAll<HTMLElement>('td, th, dd, dt, button, input, select, a, legend, label, .to-pay-line > span')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && e.closest('.visually-hidden') === null && getComputedStyle(e).clipPath === 'none' && (e.closest('thead') === null || getComputedStyle(e.closest('thead')!).clipPath === 'none') && getComputedStyle(e).visibility !== 'hidden'; });
  for (const e of leaf) { const g = document.createRange(); g.selectNodeContents(e); const q = g.getBoundingClientRect(), r = e.getBoundingClientRect(); if (r.right > edge.right + 1 || q.right > edge.right + 1) out.push(`${name(e)} goes past the edge`);
    if (e.matches('input:not([type=date], [role=combobox]), select, button') && e.scrollWidth > e.clientWidth + 2) out.push(`${name(e)} ${(e as HTMLInputElement).value ?? ''} cut off ${e.scrollWidth}/${e.clientWidth}`);
    // A sum or a date is never broken over two lines.
    const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n !== null; n = w.nextNode()) for (const m of (n.textContent ?? '').matchAll(/₹[\d,.]+|\d\d-\d\d-\d{4}/g)) { g.setStart(n, m.index); g.setEnd(n, m.index + m[0].length); if (new Set([...g.getClientRects()].map((c) => Math.round(c.top))).size > 1) out.push(`${m[0]} is broken in ${name(e)}`); } }
  for (const e of document.querySelectorAll<HTMLElement>('#main td')) { const q = e.getBoundingClientRect(), n = (e.textContent ?? '').trim().length; if (n > 6 && q.height > 130 && q.width < 150 && document.querySelector('[role=dialog]') === null) out.push(`${name(e)} squeezed to ${Math.round(q.width)} wide, ${Math.round(q.height)} tall`); }
  return [...new Set(out)];
});

test('1029-1 a list set: named in the box, kept by a save of only the reason, changed, kept when the box is emptied, and cleared by Use the default', async ({ page, baseURL }) => {
  await set(a); await as(page, baseURL!, 'admin'); await page.goto('/admin/settings'); await expect(row(page)).toContainText(A);
  await act(page, 'Change'); await expect(box(page)).toHaveValue(A); await expect(d(page)).toContainText('For none, use “Use the default” in the setting’s actions.'); say('focus on opening', await focused(page)); await save(page, 'Only a reason'); expect(await now()).toBe(a); await expect(row(page)).toContainText(A); say('the log after only a reason', await last());
  await act(page, 'Change'); await box(page).fill('L second'); await page.getByRole('option', { name: B }).click(); await save(page, 'Another list'); expect(await now()).toBe(b); await expect(row(page)).toContainText(B);
  await act(page, 'Change'); await expect(box(page), 'the new one, not the old').toHaveValue(B); await box(page).fill(''); await save(page, 'Emptied the box'); expect(await now(), 'an emptied box keeps the list').toBe(b); await expect(row(page)).toContainText(B);
  await act(page, 'Change'); await box(page).fill('nothing like it'); await why(page).fill('Typed only'); await d(page).getByRole('button', { name: 'Save the setting' }).click(); await page.waitForTimeout(1200); say('typed, not picked', [await d(page).count(), (await box(page).count()) === 0 ? '' : await box(page).evaluate((e) => [(e as HTMLInputElement).value, e.getAttribute('aria-invalid'), (e.closest('.kit-field') ?? e.parentElement!).textContent])]); expect(await now()).toBe(b); if (await d(page).count() > 0) { page.once('dialog', (q) => void q.accept()); await d(page).getByRole('button', { name: 'Cancel' }).click(); await expect(d(page)).toHaveCount(0); }
  await act(page, 'Use the default'); await d(page).getByRole('textbox').fill('None again'); await d(page).getByRole('button', { name: 'Use the default' }).click(); await expect(d(page)).toHaveCount(0); expect(await now()).toBeNull(); await expect(row(page)).not.toContainText(B); say('the row with none', (await row(page).innerText()).replace(/\s+/g, ' '));
  await act(page, 'Change'); await expect(box(page)).toHaveValue(''); await save(page, 'Still none'); expect(await now()).toBeNull(); await act(page, 'Change'); await box(page).fill('L first'); await page.getByRole('option', { name: A }).click(); await save(page, 'From none'); expect(await now()).toBe(a);
});
test.describe('1029 closing', () => { test.use({ expectedStatuses: [400, 409, 422] });
test('1029-2 opened and closed untouched asks nothing; a pick asks; a list switched off since still shows', async ({ page, baseURL }) => {
  await set(a); await as(page, baseURL!, 'admin'); await page.goto('/admin/settings'); const asked: string[] = []; page.on('dialog', (q) => { asked.push(q.message()); void q.accept(); });
  await act(page, 'Change'); await expect(box(page)).toHaveValue(A); await d(page).getByRole('button', { name: 'Cancel' }).click(); await expect(d(page)).toHaveCount(0); expect(asked).toEqual([]);
  await act(page, 'Change'); await box(page).fill('L second'); await page.getByRole('option', { name: B }).click(); await d(page).getByRole('button', { name: 'Cancel' }).click(); await expect(d(page)).toHaveCount(0); expect(asked).toHaveLength(1); expect(await now()).toBe(a);
  await set(c); await sql('update radcore.price_lists set active = false where id = $1', [c]); await page.reload(); await act(page, 'Change'); await expect(box(page)).toHaveValue(C); await why(page).fill('Only a reason, list off'); await d(page).getByRole('button', { name: 'Save the setting' }).click(); await page.waitForTimeout(2000); say('saving a list switched off', [await d(page).count(), (await d(page).count()) === 0 ? '' : await d(page).getByRole('alert').allInnerTexts(), (await now()) === c]); expect(await now(), 'never unset').toBe(c); await sql('update radcore.price_lists set active = true where id = $1', [c]);
});
});
test('1029-3 at 1366, 390 and 320, light and dark', async ({ page, baseURL }) => {
  await set(c); await as(page, baseURL!, 'admin'); await page.goto('/admin/settings'); await act(page, 'Change'); await expect(box(page)).toHaveValue(C); const found: string[] = [];
  for (const theme of ['light', 'dark']) { await page.evaluate((x) => { localStorage.setItem('radcore-theme', x); document.documentElement.dataset['theme'] = x; }, theme); for (const [w, h] of [[1366, 768], [390, 844], [320, 640]] as const) { await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(300); for (const x of await wrong(page)) found.push(`${theme} ${w}: ${x}`); await expectAccessible(page); } } expect(found).toEqual([]);
});
test.describe('1029 reads that fail', () => { test.use({ expectedStatuses: [403, 503] });
test('1029-4 the list can’t be read just now, or not by this person: said, and never saved as none', async ({ page, baseURL }) => {
  await set(a); await as(page, baseURL!, 'admin'); await page.goto('/admin/settings'); await expect(row(page)).toContainText(A); const at = (url: URL) => url.pathname === `/api/price-lists/${a}`;
  await page.route(at, (q) => q.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'unavailable', message: 'Try later', issues: [], requestId: randomUUID() }) })); await page.reload(); await act(page, 'Change'); await expect(btn(page, 'Try again')).toBeVisible({ timeout: 60_000 }); await expect(d(page).getByRole('button', { name: 'Save the setting' })).toHaveCount(0); say('a failed read', (await d(page).innerText()).replace(/\s+/g, ' ')); await expectAccessible(page);
  await page.unroute(at); await btn(page, 'Try again').click(); await expect(box(page)).toHaveValue(A, { timeout: 15_000 }); say('focus after Try again', await focused(page)); await save(page, 'After trying again'); expect(await now()).toBe(a);
  const k = `l_${u.toLowerCase().replace(/\d/g, (x) => 'ghijklmnop'[Number(x)]!)}`; await seedRole(k, k, ['session:read', 'settings:read', 'settings:write']); await page.context().clearCookies(); await as(page, baseURL!, k); await page.goto('/admin/settings'); await expect(row(page)).toBeVisible(); say('their row', (await row(page).innerText()).replace(/\s+/g, ' ')); await act(page, 'Change');
  await expect(d(page).getByRole('alert')).toHaveText('You can’t change this setting here: the price lists aren’t shown to you.', { timeout: 60_000 }); for (const w of [1366, 320]) { await page.setViewportSize({ width: w, height: 700 }); expect(await wrong(page)).toEqual([]); await expectAccessible(page); } say('closing it', await d(page).getByRole('button').allInnerTexts()); await page.keyboard.press('Escape'); await expect(d(page)).toHaveCount(0); expect(await now()).toBe(a); say('focus after closing', await focused(page));
});
});
