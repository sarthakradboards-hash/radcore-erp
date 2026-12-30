// Test round only, never merged (RAD-277, #923): settings that name places are picked and shown by name, saved for real. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { expect, seriousA11yIssues, test } from './fixtures.ts';
import { main } from './o3.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';

type Cookies = Parameters<ReturnType<Page['context']>['addCookies']>[0];
test.use({ actionTimeout: 15_000 });
const N = (what: string, v: unknown) => console.log(`V923 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const u = randomUUID().slice(0, 5).toUpperCase();
const STORE = `Spares ${u}`, SECOND = `Second store ${u}`, OLD = `Old shelf ${u}`, BAY = `Bay one ${u}`, BAY_TWO = `Bay two ${u}`, BAY_OLD = `Bay closing ${u}`;
const LONG = `Main warehouse for spare parts and accessories behind the showroom on Sample Road, first floor, Pune ${u}`, SOLID = `Sparepartsstorebehindtheshowroom${u}`;
const PARTS = 'The parts store', THE_BAY = 'The service bay', ONLINE = 'Places counted as online stock';
const KEYS = { [PARTS]: 'service.parts_place', [THE_BAY]: 'service.bay', [ONLINE]: 'stock.shopify_places' } as const;
type Name = keyof typeof KEYS;
const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/;
let api: APIRequestContext, admin: Cookies, id: Record<string, string>, origin: string;
const send = async (r: APIRequestContext, method: 'post' | 'put' | 'patch', path: string, data: unknown) => r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
const ok = async (method: 'post' | 'put' | 'patch', path: string, data: unknown) => { const r = await send(api, method, path, data); expect(r.status(), `${path} ${await r.text()}`).toBe(200); return (await r.json()) as { id: string }; };
const active = (name: string, on: boolean) => ok('patch', `/stock/locations/${id[name]}`, { id: id[name], active: on });
const store = (name: Name, value: string | null) => ok('put', `/settings/${KEYS[name]}`, { key: KEYS[name], value, reason: 'E2E: made ready' });
const stored = async (name: Name) => ((await (await api.get('/api/settings?input=%7B%7D')).json()) as { settings: { key: string; value: unknown }[] }).settings.find((s) => s.key === KEYS[name])!.value;
test.beforeAll(async ({ baseURL }) => {
  origin = baseURL!; api = await apiSignIn(baseURL!, (await seedPerson('admin')).email); admin = (await api.storageState()).cookies; id = {}; let n = 0;
  for (const [name, kind] of [[STORE, 'stores'], [SECOND, 'stores'], [OLD, 'stores'], [BAY, 'service_bay'], [BAY_TWO, 'service_bay'], [BAY_OLD, 'service_bay'], [LONG, 'stores'], [SOLID, 'stores']] as const) id[name] = (await ok('post', '/stock/locations', { code: `P${n++}-${u}`, name, kind, partyId: null })).id;
});
test.beforeEach(async () => { for (const n of Object.keys(KEYS) as Name[]) await store(n, null); });
test.afterAll(async () => { for (const n of Object.keys(KEYS) as Name[]) await store(n, null); await api.dispose(); });

const row = (page: Page, name: Name) => main(page).getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
const value = (page: Page, name: Name) => row(page, name).getByRole('cell').nth(1);
const dialog = (page: Page) => page.getByRole('dialog');
const chosen = (page: Page) => dialog(page).getByRole('list', { name: 'Places chosen' }).getByRole('listitem');
const box = (page: Page, name: Name) => dialog(page).getByRole('combobox', { name });
const at = (p: Page) => p.evaluate(() => { const a = document.activeElement as HTMLElement | null; return `${a?.tagName} ${a?.getAttribute('role') ?? ''} ${a?.getAttribute('aria-label') ?? a?.getAttribute('name') ?? a?.textContent?.slice(0, 40) ?? ''}`; });
const open = async (page: Page, who = admin) => { await page.context().addCookies(who); await page.goto('/admin/settings'); await expect(main(page).getByText(PARTS, { exact: true })).toBeVisible({ timeout: 20_000 }); };
const change = async (page: Page, name: Name) => { await page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click(); await page.getByRole('menuitem', { name: 'Change' }).click(); await expect(dialog(page)).toBeVisible(); };
const pick = async (page: Page, name: Name, text: string) => { await box(page, name).fill(text); await page.getByRole('option', { name: text }).first().click(); };
const save = (page: Page, why = 'E2E: by name') => dialog(page).getByRole('textbox', { name: 'Reason' }).fill(why).then(() => dialog(page).getByRole('button', { name: 'Save the setting' }).click());
const saved = async (page: Page, name: Name, shown: string | string[], kept: unknown) => { await expect(dialog(page)).toHaveCount(0); await expect(value(page, name)).toHaveText(typeof shown === 'string' ? shown : shown.join(', ')); expect(await stored(name), `${name} stored`).toBe(kept); await page.reload(); await expect(value(page, name)).toHaveText(typeof shown === 'string' ? shown : shown.join(', '), { timeout: 20_000 }); };
let said: string[] = []; test.beforeEach(({ pageProblems }) => { said = pageProblems; });
const shot = async (p: Page, name: string, full = false) => { const had = said.length; await p.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: full }); await p.waitForTimeout(150); const mine = said.splice(had).filter((x) => !/inline/.test(x) || !/style-src|stylesheet/.test(x)); said.push(...mine); };
/** Takes the console and network lines of a failure made on purpose out of the page's problems. */
const meant = (re: RegExp) => { for (let i = said.length - 1; i >= 0; i--) if (re.test(said[i]!)) said.splice(i, 1); };

for (const name of [PARTS, THE_BAY] as Name[]) test(`923-1 ${name}: picked, changed and removed, each saved for real and there after a reload`, async ({ page }) => {
  const [a, b] = name === PARTS ? [STORE, SECOND] : [BAY, BAY_TWO]; await open(page); await expect(value(page, name)).toHaveText('None'); expect(await row(page, name).innerText()).not.toMatch(/place id/i);
  await change(page, name); await expect(chosen(page)).toHaveCount(0); await pick(page, name, a!); await expect(box(page, name)).toHaveValue(a!); await expect(chosen(page)).toHaveText([new RegExp(`^${a}`)]); await save(page); await saved(page, name, a!, id[a!]);
  // Another in its place: one only, never two.
  await change(page, name); await expect(box(page, name)).toHaveValue(a!); await pick(page, name, b!); await expect(chosen(page)).toHaveCount(1); await save(page); await saved(page, name, b!, id[b!]);
  await change(page, name); await dialog(page).getByRole('button', { name: `Remove ${b}` }).click(); await expect(chosen(page)).toHaveCount(0); await expect(box(page, name)).toHaveValue(''); await save(page); await saved(page, name, 'None', '');
});
test('923-2 several places: added, one removed, the rest kept in order', async ({ page }) => {
  await open(page); await change(page, ONLINE); for (const n of [STORE, SECOND, BAY]) { await pick(page, ONLINE, n); await expect(box(page, ONLINE)).toHaveValue(''); } await pick(page, ONLINE, STORE); await expect(chosen(page), 'the same one twice stays one').toHaveCount(3);
  await save(page); await saved(page, ONLINE, [STORE, SECOND, BAY], [STORE, SECOND, BAY].map((n) => id[n]).join(','));
  await change(page, ONLINE); await expect(chosen(page)).toHaveCount(3); await dialog(page).getByRole('button', { name: `Remove ${SECOND}` }).click(); await save(page); await saved(page, ONLINE, [STORE, BAY], [STORE, BAY].map((n) => id[n]).join(','));
  // By its code too.
  await change(page, ONLINE); await box(page, ONLINE).fill(`P1-${u}`); await page.getByRole('option', { name: SECOND }).click(); await expect(chosen(page)).toHaveCount(3); for (const n of [STORE, BAY, SECOND]) await dialog(page).getByRole('button', { name: `Remove ${n}` }).click(); await save(page); await saved(page, ONLINE, 'None', '');
});
test('923-3 a place switched off keeps its name, is not offered, and can stay or go', async ({ page }) => {
  await active(OLD, true); await store(PARTS, id[OLD]!); await store(ONLINE, `${id[OLD]},${id[STORE]}`); await active(OLD, false); await open(page); await expect(value(page, PARTS)).toHaveText(OLD); await expect(value(page, ONLINE)).toHaveText(`${OLD}, ${STORE}`);
  await change(page, ONLINE); await expect(chosen(page).first()).toContainText(OLD); await box(page, ONLINE).fill(OLD); await expect(dialog(page).locator('[cmdk-empty]')).toBeVisible(); await expect(page.getByRole('option')).toHaveCount(0); N('not offered', await dialog(page).locator('[cmdk-empty]').allInnerTexts());
  await box(page, ONLINE).fill(''); await pick(page, ONLINE, SECOND); await save(page); await saved(page, ONLINE, [OLD, STORE, SECOND], [OLD, STORE, SECOND].map((n) => id[n]).join(','));
  await change(page, PARTS); N('a switched-off place in the dialog', await dialog(page).innerText()); await dialog(page).getByRole('button', { name: `Remove ${OLD}` }).click(); await save(page); await saved(page, PARTS, 'None', '');
});
test('923-4 the bay offers bays only; a refused save says why, keeps the choice and lets another be saved', async ({ page }) => {
  await active(BAY_OLD, true); await open(page); await change(page, THE_BAY); await box(page, THE_BAY).fill(STORE); await expect(dialog(page).locator('[cmdk-empty]')).toBeVisible(); await expect(page.getByRole('option')).toHaveCount(0); await box(page, THE_BAY).fill('');
  // Switched off by someone else between the pick and the save.
  await pick(page, THE_BAY, BAY_OLD); await active(BAY_OLD, false); await save(page, 'Kept words'); const alert = dialog(page).getByRole('alert').filter({ hasText: /\S/ }); await expect(alert.first()).toBeVisible(); N('refused', await alert.allInnerTexts()); N('place after a refusal', await at(page)); await shot(page, 'refused');
  expect((await alert.allInnerTexts()).join()).not.toMatch(ID); await expect(chosen(page)).toHaveText([new RegExp(BAY_OLD)]); await expect(dialog(page).getByRole('textbox', { name: 'Reason' })).toHaveValue('Kept words'); expect(await stored(THE_BAY)).toBe(''); meant(/HTTP 4\d\d: PUT|status of 4/);
  await pick(page, THE_BAY, BAY); await dialog(page).getByRole('button', { name: 'Save the setting' }).click(); await saved(page, THE_BAY, BAY, id[BAY]);
  // No reason; then the server down.
  await change(page, THE_BAY); await pick(page, THE_BAY, BAY_TWO); await dialog(page).getByRole('button', { name: 'Save the setting' }).click(); const reason = dialog(page).getByRole('textbox', { name: 'Reason' }); await expect(reason).toHaveAttribute('aria-invalid', 'true'); await expect(reason).toBeFocused();
  await page.route(/\/api\/settings\/service\.bay$/, (r) => r.fulfill({ status: 500, json: { code: 'internal', message: 'Something went wrong', issues: [], requestId: 'x' } })); await save(page); await expect(alert.first()).toBeVisible(); N('server down', await alert.allInnerTexts()); await expect(chosen(page)).toHaveText([new RegExp(BAY_TWO)]); await page.unroute(/\/api\/settings\/service\.bay$/); meant(/HTTP 500|status of 500/);
  await dialog(page).getByRole('button', { name: 'Save the setting' }).click(); await saved(page, THE_BAY, BAY_TWO, id[BAY_TWO]);
});
test('923-5 who may see and change: no Change without the right, no name or id without places', async ({ page, baseURL }) => {
  await store(PARTS, id[STORE]!); await store(ONLINE, `${id[STORE]},${id[SECOND]}`); await store(THE_BAY, id[BAY]!);
  const person = async (key: string, grants: string[]) => { await seedRole(key, `E2E ${key}`, ['session:read', ...grants]); const r = await apiSignIn(baseURL!, (await seedPerson(key)).email); return r; };
  const reader = await person('x_settings_reader', ['settings:read', 'locations:read']); await open(page, (await reader.storageState()).cookies); await expect(value(page, PARTS)).toHaveText(STORE); await expect(value(page, ONLINE)).toHaveText(`${STORE}, ${SECOND}`); await expect(main(page).getByRole('button', { name: /^Actions for/ })).toHaveCount(0);
  const put = await send(reader, 'put', '/settings/service.parts_place', { key: 'service.parts_place', value: id[SECOND], reason: 'E2E: not allowed' }); expect(put.status()).toBe(403); expect(await stored(PARTS)).toBe(id[STORE]); await reader.dispose();
  const blind = await person('x_settings_blind', ['settings:read']); await page.context().clearCookies(); await open(page, (await blind.storageState()).cookies); for (const n of [PARTS, THE_BAY, ONLINE] as Name[]) await expect(value(page, n)).toContainText('A place (not shown to you)', { timeout: 20_000 }); N('without places', [await value(page, PARTS).innerText(), await value(page, ONLINE).innerText()]);
  const text = await main(page).innerText(); expect(text).not.toMatch(ID); expect(text).not.toContain(STORE); await shot(page, 'blind'); meant(/HTTP 403|status of 403/); await blind.dispose();
});
test('923-6 long names at 320, 390 and 1366 px, light and dark: the list and both dialogs', async ({ page }) => {
  test.setTimeout(240_000); await store(PARTS, id[LONG]!); await store(ONLINE, [LONG, SOLID, STORE].map((n) => id[n]).join(',')); await open(page); await expect(value(page, PARTS)).toHaveText(LONG); const found: string[] = [];
  const look = async (where: string) => { await shot(page, where.replaceAll(' ', '-')); found.push(...(await page.evaluate(() => { const wide = document.documentElement.clientWidth, out: string[] = []; const side = document.documentElement.scrollWidth - wide; if (side > 0) out.push(`sideways ${side}px`);
    const d = document.querySelector<HTMLElement>('[role="dialog"]'); if (d !== null) { if (d.scrollWidth > d.clientWidth + 1) out.push(`the dialog swipes ${d.scrollWidth - d.clientWidth}px`); const f = d.getBoundingClientRect(); for (const x of d.querySelectorAll<HTMLElement>('button, input, textarea, li')) { const r = x.getBoundingClientRect(); if (x.checkVisibility() && r.width > 1 && (r.right > f.right + 1 || r.left < f.left - 1)) out.push(`${x.tagName} ${x.textContent?.slice(0, 20)} sticks out ${Math.round(r.right - f.right)}px`); if (x.tagName === 'BUTTON' && r.height < 24) out.push(`button only ${Math.round(r.height)}px high`); } }
    return out; })).map((x) => `${where}: ${x}`), ...(await seriousA11yIssues(page)).map((x) => `${where}: ${String(x)}`)); };
  for (const width of [320, 390, 1366]) for (const colorScheme of ['light', 'dark'] as const) { await page.setViewportSize({ width, height: 740 }); await page.emulateMedia({ colorScheme }); await row(page, ONLINE).evaluate((e) => e.scrollIntoView({ block: 'center' })); await look(`list ${width} ${colorScheme}`);
    for (const name of [PARTS, ONLINE] as Name[]) { await change(page, name); await expect(chosen(page).first()).toContainText(LONG); await look(`${name === PARTS ? 'one' : 'several'} ${width} ${colorScheme}`); if (colorScheme === 'light') N(`chosen, ${name === PARTS ? 'one' : 'several'}, ${width}`, await chosen(page).evaluateAll((all) => all.map((li) => { const b = li.querySelector('button')!.getBoundingClientRect(), l = li.getBoundingClientRect(), g = document.createRange(); g.selectNode(li.firstChild!); const lines = [...g.getClientRects()], last = lines.at(-1)!; return { nameLines: lines.length, row: [Math.round(l.width), Math.round(l.height)], button: [Math.round(b.width), Math.round(b.height)], buttonOver: [...lines].some((r) => Math.min(r.right, b.right) - Math.max(r.left, b.left) > 1 && Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) > 1), cutOff: Math.max(0, Math.round(Math.max(...lines.map((r) => r.right)) - li.closest('[role="dialog"]')!.getBoundingClientRect().right)), besideLastLine: Math.abs((last.top + last.bottom) / 2 - (b.top + b.bottom) / 2) < 12 }; }))); await box(page, name).fill('Spare'); await expect(page.getByRole('option').first()).toBeVisible(); await look(`${name === PARTS ? 'one' : 'several'} open ${width} ${colorScheme}`); await box(page, name).fill(''); await dialog(page).getByRole('button', { name: 'Cancel' }).click(); await expect(dialog(page)).toHaveCount(0); } }
  expect(found).toEqual([]);
});
test('923-7 by keyboard alone: open, pick, remove, save, and the place is kept', async ({ page }) => {
  await open(page); const go = async (target: Locator, max = 40) => { for (let i = 0; i < max; i++) { if (await target.evaluate((e) => e === document.activeElement)) return; await page.keyboard.press('Tab'); } throw new Error(`Tab never reached it; at ${await at(page)}`); };
  const actions = page.getByRole('button', { name: `Actions for ${ONLINE}`, exact: true }); const start = async () => { await actions.focus(); await page.keyboard.press('Enter'); await expect(page.getByRole('menuitem', { name: 'Change' })).toBeFocused(); await page.keyboard.press('Enter'); await expect(dialog(page)).toBeVisible(); };
  await start(); N('place on opening', await at(page)); for (const n of [STORE, SECOND]) { await go(box(page, ONLINE)); await page.keyboard.type(n); await expect(page.getByRole('option', { name: n })).toBeVisible(); await page.keyboard.press('Enter'); await expect(chosen(page).filter({ hasText: n })).toHaveCount(1); await expect(box(page, ONLINE)).toBeFocused(); }
  await go(dialog(page).getByRole('button', { name: `Remove ${STORE}` })); await page.keyboard.press('Enter'); await expect(chosen(page)).toHaveCount(1); await page.waitForTimeout(300); const after = await at(page); N('place after Remove', after); await page.keyboard.press('Tab'); N('next Tab', await at(page)); expect(await page.evaluate(() => document.querySelector('[role="dialog"]')!.contains(document.activeElement)), 'the keyboard stays in the dialog').toBe(true);
  await go(dialog(page).getByRole('textbox', { name: 'Reason' })); await page.keyboard.type('E2E: by keyboard'); await go(dialog(page).getByRole('button', { name: 'Save the setting' })); await page.keyboard.press('Enter'); await expect(dialog(page)).toHaveCount(0); await expect(value(page, ONLINE)).toHaveText(SECOND); await expect(actions, 'back where it opened').toBeFocused(); expect(await stored(ONLINE)).toBe(id[SECOND]);
  await start(); await page.keyboard.press('Escape'); await expect(dialog(page)).toHaveCount(0); await expect(actions).toBeFocused();
});
test('923-8 facts: is a picked or removed place lost without a question on closing?', async ({ page }) => {
  const asked: string[] = []; page.on('dialog', (d) => { asked.push(d.message()); void d.accept(); }); await store(PARTS, id[STORE]!); await open(page);
  await change(page, PARTS); await pick(page, PARTS, SECOND); await dialog(page).getByRole('button', { name: 'Cancel' }).click(); await expect(dialog(page)).toHaveCount(0); N('asked after a pick', asked.splice(0));
  await change(page, PARTS); await expect(chosen(page), 'the unsaved pick is gone').toContainText([STORE]); await dialog(page).getByRole('button', { name: `Remove ${STORE}` }).click(); await page.keyboard.press('Escape'); await expect(dialog(page)).toHaveCount(0); N('asked after a removal', asked.splice(0));
  await change(page, PARTS); await dialog(page).getByRole('textbox', { name: 'Reason' }).fill('Half a reason'); await dialog(page).getByRole('button', { name: 'Cancel' }).click(); await expect(dialog(page)).toHaveCount(0); N('asked after typing a reason', asked.splice(0)); expect(await stored(PARTS)).toBe(id[STORE]);
  expect(await main(page).innerText(), 'no id on the page').not.toMatch(ID);
});
