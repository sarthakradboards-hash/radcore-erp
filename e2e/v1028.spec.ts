// Test round only, never merged (RAD-277, #1028): the audit trail names several places and leaves store keys out. Made-up data.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, seriousA11yIssues, test } from './fixtures.ts';
import { call, enc, main, sql, theme, today } from './o3.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';
test.use({ actionTimeout: 20_000 });
test.describe.configure({ mode: 'serial' });
const N = (what: string, v: unknown) => console.log(`V1028 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
type Row = { op: string; tableName: string; recordId: string; changed: Record<string, { old?: unknown; new?: unknown }>; refs: Record<string, { table: string; label: string | null }> };
type Cookies = Parameters<ReturnType<Page['context']>['addCookies']>[0];
const KEY = 'stock.shopify_places', u = randomUUID().slice(0, 6).toUpperCase(), gone = randomUUID();
const names = [`Shree Balaji showroom, Kothrud ${u}`, `Main stockroom behind the Hadapsar workshop ${u}`, `Counter ${u}`];
let ids: string[], admin: Cookies, only: Cookies, places: Cookies, was: unknown;
const put = (page: Page, value: string | null) => call(page.request, 'put', `/settings/${KEY}`, { key: KEY, value, reason: 'E2E: places of the store' });
test.beforeAll(async ({ baseURL }) => {
  await seedRole('x_audit_bare', 'E2E audit bare', ['session:read', 'audit:read', 'settings:read']); await seedRole('x_audit_places', 'E2E audit places', ['session:read', 'audit:read', 'locations:read']);
  const as = async (role: string) => { const a = await apiSignIn(baseURL!, (await seedPerson(role)).email); const c = (await a.storageState()).cookies as Cookies; await a.dispose(); return c; };
  admin = await as('admin'); only = await as('x_audit_bare'); places = await as('x_audit_places');
  ids = []; for (const [i, name] of names.entries()) ids.push(String((await sql("insert into radcore.locations (code, name, kind) values ($1, $2, 'store') returning id", [`P${i}${u}`, name]))[0]!['id']));
});
const be = async (page: Page, c: Cookies) => { await page.context().clearCookies(); await page.context().addCookies(c); };
const trail = async (page: Page, filter: object) => (await call<{ items: Row[] }>(page.request, 'get', `/admin/audit?input=${enc({ filter: { occurred: { from: today, to: today }, ...filter }, limit: 50 })}`)).items;
const rows = (page: Page) => main(page).locator('tr[data-row]').filter({ visible: true });
const show = async (page: Page, by: { kind?: string; id?: string }) => {
  await page.goto('/admin/audit'); await expect(rows(page).first()).toBeVisible(); const f = page.getByRole('form').filter({ visible: true }); if (await f.count() === 0) await main(page).getByRole('button', { name: /^Filters/ }).filter({ visible: true }).click();
  if (by.kind !== undefined) await f.getByLabel('Kind of record').selectOption(by.kind); if (by.id !== undefined) await f.getByLabel('Record id').fill(by.id);
  const got = page.waitForResponse((r) => r.url().includes('/api/admin/audit?')); await f.getByRole('button', { name: 'Show', exact: true }).click(); await got; await expect(main(page).locator('.kit-skeleton-row').filter({ visible: true })).toHaveCount(0);
};
const RAW = /[0-9a-f]{8}-[0-9a-f]{4}-/;
const values = (page: Page) => rows(page).locator('.admin-changes > div').filter({ has: page.locator('dt', { hasText: /^Value$/ }) }).locator('dd').allInnerTexts();

test('1028-1 one, several, another order, none and a deleted place, each by name; a bare reader gets no name', async ({ page }) => {
  test.setTimeout(180_000); await be(page, admin); const [a, b, c] = ids as [string, string, string], [A, B, C] = names as [string, string, string];
  was = (await call<{ settings: { key: string; value: unknown; changed: boolean }[] }>(page.request, 'get', '/settings')).settings.find((x) => x.key === KEY); N('before', was);
  const start = (await trail(page, { recordId: KEY })).length;
  for (const v of [a, `${a},${b}`, `${c},${b},${a}`, `${b},${gone}`]) await put(page, v);
  const mine = (await trail(page, { recordId: KEY })); expect(mine.length).toBe(start + 4);
  await show(page, { id: KEY }); const said = (await values(page)).slice(0, 4); N('admin reads', said);
  // Newest first; `old → new`. The first change may start from nothing.
  expect(said[0]).toBe(`${C}, ${B}, ${A} → ${B}, a record`); expect(said[1]).toBe(`${A}, ${B} → ${C}, ${B}, ${A}`); expect(said[2]).toBe(`${A} → ${A}, ${B}`); expect(said[3]).toContain(A);
  expect(await rows(page).allInnerTexts().then((x) => x.slice(0, 4).filter((t) => RAW.test(t)))).toEqual([]);
  await be(page, places); await show(page, { id: KEY }); expect((await values(page)).slice(0, 3)).toEqual(said.slice(0, 3));
  // Without locations:read: neither the answer nor the page names a place.
  await be(page, only); const bare = await trail(page, { recordId: KEY }); const text = JSON.stringify(bare); for (const n of names) expect(text).not.toContain(n); expect(bare.slice(0, 4).flatMap((r) => Object.values(r.refs)).filter((x) => x.label !== null)).toEqual([]);
  await show(page, { id: KEY }); const less = (await values(page)).slice(0, 4); N('bare reads', less); expect(less[1]).toBe('a location, a location → a location, a location, a location'); expect(less[0]).toBe('a location, a location, a location → a location, a record');
  const all = (await rows(page).allInnerTexts()).slice(0, 4).join('\n'); for (const n of names) expect(all).not.toContain(n); expect(all).not.toMatch(RAW);
});

test('1028-2 no store address for a file or an export, on either tab', async ({ page }) => {
  test.setTimeout(180_000); await be(page, admin);
  const { exportId } = await call<{ exportId: string }>(page.request, 'post', '/platform/masters/exports', { filter: {} });
  await expect.poll(async () => (await call<{ status: string }>(page.request, 'get', `/exports/${exportId}?input=${enc({ id: exportId })}`)).status, { timeout: 60_000 }).toBe('ready'); await call(page.request, 'post', `/exports/${exportId}/download`, { id: exportId });
  const store = `item_picture/${randomUUID()}`; await sql("insert into radcore.files (kind, store_key, filename, content_type, size, status) values ('item_picture', $1, 'made-up.png', 'image/png', 1, 'ready')", [store]);
  const exp = await trail(page, { recordId: exportId }), files = await trail(page, { tableName: 'files' }); N('export rows', exp.map((r) => [r.op, r.changed])); N('file row', files[0]?.changed);
  expect(exp.some((r) => r.op === 'update')).toBe(true); expect(files.length).toBeGreaterThan(0);
  for (const r of [...exp, ...files]) { expect(Object.keys(r.changed)).not.toContain('store_key'); expect(Object.keys(r.changed).length, `${r.tableName} ${r.op} still says something`).toBeGreaterThan(0); } expect(JSON.stringify([exp, files])).not.toMatch(/"(item_picture|export|statement)\/[0-9a-f]/);
  const clean = async (where: string) => { for (const d of await rows(page).locator('details:not([open]) > summary').all()) await d.click(); const text = (await rows(page).allInnerTexts()).join('\n'); expect(text, where).not.toMatch(/store key|item_picture\/|export\//i); expect(text, where).not.toMatch(RAW); N(where, text.slice(0, 400)); };
  await show(page, { id: exportId }); await clean('the export’s rows'); await show(page, { kind: 'files' }); await clean('the files’ rows');
  await page.goto('/admin/audit'); await page.getByRole('tab', { name: 'Security events' }).click(); await expect(rows(page).first()).toBeVisible(); await expect(rows(page).filter({ hasText: /download/i }).first()).toBeVisible(); await clean('security events');
});

test('1028-3 long place names at 320, 768 and 1366 px, light and dark', async ({ page, pageProblems }) => {
  test.setTimeout(180_000); await be(page, admin); const found: string[] = [];
  for (const width of [320, 768, 1366]) { await page.setViewportSize({ width, height: 800 }); await show(page, { id: KEY });
    for (const to of ['light', 'dark'] as const) { await theme(page, to); await page.waitForTimeout(200);
      const out = await page.evaluate(() => { const wide = document.documentElement.clientWidth, bad: string[] = []; if (document.documentElement.scrollWidth > wide) bad.push(`page swipes ${document.documentElement.scrollWidth - wide}px`); for (const d of document.querySelectorAll<HTMLElement>('#main .admin-changes dd')) if (d.checkVisibility() && (d.scrollWidth > d.clientWidth + 1 || d.getBoundingClientRect().right > wide)) bad.push(`past its box: ${d.textContent!.slice(0, 60)}`); return bad; }); found.push(...out.map((x) => `${width} ${to}: ${x}`));
      found.push(...(await seriousA11yIssues(page)).map((x) => `${width} ${to}: ${String(x)}`)); const had = pageProblems.length; await page.screenshot({ path: test.info().outputPath(`places-${width}-${to}.png`) }); await page.waitForTimeout(150); const mine = pageProblems.splice(had).filter((x) => !/inline/.test(String(x)) || !/style-src|stylesheet/.test(String(x))); pageProblems.push(...mine); }
    await theme(page, 'light'); }
  expect(found).toEqual([]);
});
test.afterAll(async ({ browser, baseURL }) => { const c = await browser.newContext({ baseURL: baseURL! }); const p = await c.newPage(); await c.addCookies(admin); const w = was as { value: string; changed: boolean } | undefined; await put(p, w?.changed === true ? w.value : null); await c.close(); });
