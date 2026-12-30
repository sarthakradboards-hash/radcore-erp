// NOT COMMITTED. RAD-271 (#841): the Edit form on the employee page. Made-up people only.
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';

const WRITER = 'x_emp_writer', READER = 'x_emp_reader', MASKED = 'x_emp_masked';
test.use({ storageState: stateFor(WRITER), expectedStatuses: [422, 403, 500], actionTimeout: 20_000 });
const R = randomBytes(3).toString('hex').toUpperCase();
const N = (k: string, v: unknown) => console.log('V841', test.info().project.name, k, '=>', JSON.stringify(v));
const ROLES = [[WRITER, ['employees:read', 'employees:write', 'pii:read']], [READER, ['employees:read', 'pii:read']], [MASKED, ['employees:read', 'employees:write']]] as const;
const HERE = `Present ${R}`, GONE = `Departed ${R}`;
const ids: Record<string, string> = {};

async function send(r: APIRequestContext, method: 'post' | 'patch', path: string, data: unknown) {
  const res = await r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? '3100'}` } });
  expect(res.status(), await res.text()).toBe(200); return (await res.json()) as { id: string };
}
test.beforeAll(async ({ baseURL }) => {
  test.setTimeout(120_000);
  for (const [key, grants] of ROLES) {
    await seedRole(key, `E2E ${key}`, ['session:read', ...grants]); writeFileSync(stateFor(key), JSON.stringify({ cookies: [], origins: [] }));
    const who = await apiSignIn(baseURL!, (await seedPerson(key)).email); await who.storageState({ path: stateFor(key) });
    if (key === WRITER && ids['here'] === undefined) {
      ids['here'] = (await send(who, 'post', '/hr/employees', { code: `HERE-${R}`, name: HERE, phone: '9000012345', email: `here-${R.toLowerCase()}@example.test`, designation: 'Mechanic' })).id;
      ids['gone'] = (await send(who, 'post', '/hr/employees', { code: `GONE-${R}`, name: GONE })).id; await send(who, 'patch', `/hr/employees/${ids['gone']}`, { id: ids['gone'], active: false });
    }
    await who.dispose();
  }
});

const dialog = (p: Page) => p.getByRole('dialog');
const box = (p: Page, name: string) => dialog(p).getByLabel(name, { exact: true });
const addIt = (p: Page) => dialog(p).getByRole('button', { name: 'Add employee', exact: true });
const errors = (p: Page) => dialog(p).locator('.kit-field-error').allInnerTexts();
const posts = (p: Page) => { const out: Record<string, unknown>[] = []; p.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/hr/employees')) out.push(r.postDataJSON()); }); return out; };
const open = async (p: Page) => { await p.goto('/hr/employees'); const b = p.locator('#main').getByRole('button', { name: 'Add employee', exact: true }); await expect(b).toBeVisible(); await b.click(); await expect(dialog(p)).toBeVisible(); await expect(box(p, 'Employee code')).toBeEnabled(); };
const landed = async (p: Page, name: string) => { await expect(p).toHaveURL(/\/hr\/employees\/[0-9a-f-]{36}$/, { timeout: 20_000 }); await expect(p.getByRole('heading', { level: 1, name: new RegExp(name) })).toBeVisible(); };
const fact = (p: Page, term: string) => p.locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');
const wide = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const cursor = (p: Page) => p.evaluate(() => (document.activeElement as HTMLInputElement | null)?.labels?.[0]?.innerText ?? document.activeElement?.tagName);
const table = (p: Page) => p.getByRole('table', { name: 'Employees' });
const chosen = (p: Page, name: string) => expect(p.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true');
const find = async (p: Page, text: string) => { await p.getByRole('searchbox', { name: 'Search by code or name' }).fill(text); await p.getByRole('button', { name: 'Show', exact: true }).click(); };
let n = 0; const code = () => `E${n += 1}-${randomBytes(2).toString('hex').toUpperCase()}`;


const button = (p: Page) => p.locator('#main').getByRole('button', { name: 'Edit', exact: true });
const save = (p: Page) => dialog(p).getByRole('button', { name: 'Save changes', exact: true });
const patches = (p: Page) => { const out: unknown[] = []; p.on('request', (r) => { if (r.method() === 'PATCH') out.push(r.postDataJSON()); }); return out; };
const said = 'Type the whole date, or leave the box empty.';
const FULL = { phone: '9000011111', designation: 'Mechanic', joinedOn: '2024-04-01' };
/** A new employee, made by the writer, whatever this test is signed in as. */
async function make(baseURL: string, more: object = FULL) {
  const { request } = await import('@playwright/test'); const r = await request.newContext({ baseURL, storageState: stateFor(WRITER) });
  const c = code(); const { id } = await send(r, 'post', '/hr/employees', { code: c, name: `Asha ${c}`, ...more }); await r.dispose(); return { id, code: c, name: `Asha ${c}` };
}
/** What is really stored, as the writer (pii:read) sees it. */
async function stored(baseURL: string, id: string) {
  const { request } = await import('@playwright/test'); const r = await request.newContext({ baseURL, storageState: stateFor(WRITER) });
  const res = await r.get(`/api/hr/employees/${id}?input=${encodeURIComponent(JSON.stringify({ id }))}`); expect(res.status(), await res.text()).toBe(200); const out = await res.json() as Record<string, unknown>; await r.dispose();
  return { code: out['code'], name: out['name'], phone: out['phone'], designation: out['designation'], joinedOn: out['joinedOn'] };
}
const edit = async (p: Page, id: string) => { await p.goto(`/hr/employees/${id}`); await expect(button(p)).toBeVisible(); await button(p).click(); await expect(dialog(p)).toBeVisible(); await expect(box(p, 'Employee code')).toBeEnabled(); };
const inner = (p: Page) => dialog(p).evaluate((d) => d.scrollWidth - d.clientWidth);

for (const [size, width, height] of [['wide', 1280, 800], ['320 px', 320, 640]] as const) test.describe(size, () => {
  test.use({ viewport: { width, height } });
  test(`841-1 ${size}: the form starts filled in, every box is saved once, and the page and list show it`, async ({ page, baseURL }) => {
    const e = await make(baseURL!); const sent = patches(page); await edit(page, e.id);
    for (const [name, value] of [['Employee code', e.code], ['Name', e.name], ['Phone', '+919000011111'], ['Designation', 'Mechanic'], ['Joining date', '2024-04-01']] as const) await expect(box(page, name)).toHaveValue(value);
    expect(await wide(page)).toBeLessThanOrEqual(0); expect(await inner(page)).toBeLessThanOrEqual(0); await expectAccessible(page);
    const c = code(); await box(page, 'Employee code').fill(c); await box(page, 'Name').fill(`Bina ${c}`); await box(page, 'Phone').fill('90000 22222'); await box(page, 'Designation').fill('Sales'); await box(page, 'Joining date').fill('2025-05-02');
    await save(page).dblclick(); await expect(dialog(page)).toHaveCount(0); await expect(page.getByRole('heading', { level: 1, name: `Bina ${c} (${c})` })).toBeVisible(); await expect(fact(page, 'Phone')).toHaveText('+919000022222'); await expect(fact(page, 'Designation')).toHaveText('Sales'); await expect(fact(page, 'Joined')).toContainText('02-05-2025');
    await page.waitForTimeout(1000); expect(sent).toHaveLength(1); expect(await stored(baseURL!, e.id)).toEqual({ code: c, name: `Bina ${c}`, phone: '+919000022222', designation: 'Sales', joinedOn: '2025-05-02' }); expect(await wide(page)).toBeLessThanOrEqual(0); await expectAccessible(page);
    await page.reload(); await expect(page.getByRole('heading', { level: 1, name: `Bina ${c} (${c})` })).toBeVisible(); await button(page).click(); await expect(box(page, 'Name')).toHaveValue(`Bina ${c}`); await expect(box(page, 'Joining date')).toHaveValue('2025-05-02'); await page.keyboard.press('Escape'); await expect(dialog(page)).toHaveCount(0);
    await page.getByRole('navigation', { name: 'You are here' }).getByRole('link', { name: 'Employees', exact: true }).click(); await find(page, c); await expect(table(page).getByRole('cell', { name: `Bina ${c}`, exact: true })).toBeVisible();
  });
  test(`841-2 ${size}: only what changed is sent; emptied boxes are cleared; nothing changed sends nothing`, async ({ page, baseURL }) => {
    const e = await make(baseURL!); const sent = patches(page); await edit(page, e.id); await box(page, 'Name').fill(`Chand ${e.code}`); await box(page, 'Name').press('Enter'); await expect(dialog(page)).toHaveCount(0); expect(sent).toEqual([{ name: `Chand ${e.code}` }]);
    await button(page).click(); await expect(box(page, 'Name')).toHaveValue(`Chand ${e.code}`); await save(page).click(); await expect(dialog(page)).toHaveCount(0); await page.waitForTimeout(800); expect(sent).toHaveLength(1);
    await button(page).click(); for (const name of ['Phone', 'Designation', 'Joining date']) await box(page, name).fill(''); await save(page).click(); await expect(dialog(page)).toHaveCount(0); expect(sent[1]).toEqual({ phone: null, designation: null, joinedOn: null });
    for (const name of ['Phone', 'Designation', 'Joined']) await expect(fact(page, name)).toHaveText('—'); expect(await stored(baseURL!, e.id)).toEqual({ code: e.code, name: `Chand ${e.code}`, phone: null, designation: null, joinedOn: null });
  });
  for (const how of ['the button', 'Enter in the box'] as const) test(`841-3 ${size}: half a joining date, saved with ${how}: refused, nothing sent, then put right`, async ({ page, baseURL }) => {
    const seen: Record<string, unknown> = {};
    for (const [start, more] of [['no date before', {}], ['a date before', FULL]] as const) for (const [part, keys] of [['one digit', '1'], ['day and month', '1212']] as const) {
      const e = await make(baseURL!, more); const sent = patches(page); await edit(page, e.id); await box(page, 'Designation').fill('Typed before'); if (start === 'a date before') await box(page, 'Joining date').fill('');
      await box(page, 'Joining date').focus(); await page.keyboard.type(keys); if (how === 'the button') await save(page).click(); else await page.keyboard.press('Enter');
      await page.waitForTimeout(2000); const open = await dialog(page).count() > 0; seen[`${start}, ${part}`] = open ? { errors: await errors(page), cursor: await cursor(page), sent: sent.length } : { SAVED: await fact(page, 'Joined').innerText(), sent };
      expect.soft(seen[`${start}, ${part}`]).toEqual({ errors: [said], cursor: 'Joining date', sent: 0 }); if (!open) continue;
      await expect(box(page, 'Designation')).toHaveValue('Typed before'); await box(page, 'Joining date').fill('2024-06-03'); await box(page, 'Joining date').press('Enter'); await expect(dialog(page)).toHaveCount(0); await page.waitForTimeout(500); expect(sent).toEqual([{ designation: 'Typed before', joinedOn: '2024-06-03' }]); await expect(fact(page, 'Joined')).toContainText('03-06-2024');
    }
    N(`${size} half a date, ${how}`, seen);
  });
  test(`841-4 ${size}: a refused save keeps what was typed`, async ({ page, baseURL, pageProblems }) => {
    const e = await make(baseURL!); await edit(page, e.id); const typed = async (codeNow: string) => { await expect(box(page, 'Employee code')).toHaveValue(codeNow); await expect(box(page, 'Name')).toHaveValue('Kept name'); await expect(box(page, 'Phone')).toHaveValue('9000033333'); await expect(box(page, 'Designation')).toHaveValue('Kept job'); await expect(box(page, 'Joining date')).toHaveValue('2025-01-09'); };
    await box(page, 'Name').fill('Kept name'); await box(page, 'Phone').fill('9000033333'); await box(page, 'Designation').fill('Kept job'); await box(page, 'Joining date').fill('2025-01-09');
    for (const same of [`HERE-${R}`, `gone-${R.toLowerCase()}`]) { await box(page, 'Employee code').fill(same); await save(page).click(); await expect(box(page, 'Employee code')).toHaveAccessibleDescription(/Choose another code/); await expect(box(page, 'Employee code')).toBeFocused(); await typed(same); }
    await expectAccessible(page); expect(await wide(page)).toBeLessThanOrEqual(0); expect(await inner(page)).toBeLessThanOrEqual(0);
    await box(page, 'Employee code').fill('has space'); await box(page, 'Name').fill(''); await save(page).click(); await expect(box(page, 'Employee code')).toHaveAttribute('aria-invalid', 'true'); await expect(box(page, 'Name')).toHaveAttribute('aria-invalid', 'true'); N(`${size} wrong`, await errors(page)); await box(page, 'Name').fill('Kept name'); await box(page, 'Employee code').fill(e.code);
    // The server fails, then answers.
    let fail = true; await page.route(`**/api/hr/employees/${e.id}`, async (r) => (fail && r.request().method() === 'PATCH' ? r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal', message: 'Something went wrong.', requestId: 'r1', issues: [] }) }) : r.fallback()));
    await save(page).click(); const alert = dialog(page).getByRole('alert').filter({ hasText: /\S/ }).first(); await expect(alert).toBeVisible(); N(`${size} server error`, await alert.innerText()); await typed(e.code);
    expect(await stored(baseURL!, e.id)).toEqual({ code: e.code, name: e.name, phone: '+919000011111', designation: 'Mechanic', joinedOn: '2024-04-01' }); fail = false; await save(page).click(); await expect(dialog(page)).toHaveCount(0); await expect(page.getByRole('heading', { level: 1, name: `Kept name (${e.code})` })).toBeVisible();
    expect(await stored(baseURL!, e.id)).toEqual({ code: e.code, name: 'Kept name', phone: '+919000033333', designation: 'Kept job', joinedOn: '2025-01-09' }); pageProblems.splice(0).forEach((x) => expect(x).toMatch(/HTTP (422|500): PATCH|status of (422|500)/));
  });
});

test('841-5 a full date typed key by key, Enter once: saved', async ({ page, baseURL }) => {
  const e = await make(baseURL!, {}); const sent = patches(page); await edit(page, e.id); await box(page, 'Joining date').focus(); await page.keyboard.type('01/15/2025'); await expect(box(page, 'Joining date')).toHaveValue('2025-01-15'); await page.keyboard.press('Enter'); await expect(dialog(page)).toHaveCount(0); await expect(fact(page, 'Joined')).toContainText('15-01-2025'); expect(sent).toEqual([{ joinedOn: '2025-01-15' }]);
});
test('841-5 their own code in another case, and Escape or Keep it, which save nothing', async ({ page, baseURL, browserName }) => {
  const e = await make(baseURL!); const sent = patches(page);
  for (const how of ['Escape', 'Keep it']) { await edit(page, e.id); await box(page, 'Name').fill('Not kept'); if (how === 'Escape') await page.keyboard.press('Escape'); else await dialog(page).getByRole('button', { name: 'Keep it', exact: true }).click(); await expect(dialog(page)).toHaveCount(0); if (browserName !== 'webkit') await expect(button(page)).toBeFocused(); await button(page).click(); await expect(box(page, 'Name')).toHaveValue(e.name); }
  expect(sent).toHaveLength(0); await box(page, 'Employee code').fill(e.code.toLowerCase()); await save(page).click(); await expect(dialog(page)).toHaveCount(0); expect(sent).toHaveLength(1); N('own code in lower case is stored as', (await stored(baseURL!, e.id)).code);
});
test('841-5 someone who has left can be corrected, and stays left', async ({ page }) => {
  await edit(page, ids['gone']!); await box(page, 'Designation').fill('Was here'); await save(page).click(); await expect(dialog(page)).toHaveCount(0); await expect(fact(page, 'Designation')).toHaveText('Was here'); await page.goto('/hr/employees?status=inactive'); await find(page, `gone-${R}`); await expect(table(page).getByRole('cell', { name: GONE, exact: true })).toBeVisible();
});
test.describe('without employees:write', () => {
  test.use({ storageState: stateFor(READER) });
  test('841-6 no Edit button, and the server refuses it too', async ({ page }) => {
    await page.goto(`/hr/employees/${ids['here']}`); await expect(page.getByRole('heading', { level: 1, name: new RegExp(HERE) })).toBeVisible(); await expect(fact(page, 'Phone')).toHaveText('+919000012345'); await expect(button(page)).toHaveCount(0); await expect(page.getByRole('button', { name: /edit/i })).toHaveCount(0);
    const res = await page.request.patch(`/api/hr/employees/${ids['here']}`, { data: { name: 'Refused' }, headers: { 'idempotency-key': randomUUID(), origin: new URL(page.url()).origin } }); expect(res.status()).toBe(403);
  });
});
for (const [size, width, height] of [['wide', 1280, 800], ['320 px', 320, 640]] as const) test.describe(`without pii:read, ${size}`, () => {
  test.use({ storageState: stateFor(MASKED), viewport: { width, height } });
  test(`841-7 ${size}: a masked phone is never written back; typed, it is replaced`, async ({ page, baseURL }) => {
    const e = await make(baseURL!); const sent = patches(page); const now = async () => (await stored(baseURL!, e.id)).phone;
    await edit(page, e.id); await expect(box(page, 'Phone')).toHaveValue(''); N(`${size} masked phone's hint`, await box(page, 'Phone').evaluate((i) => (i.getAttribute('aria-describedby') ?? '').split(' ').map((x) => document.getElementById(x)?.innerText).join(' '))); expect(await wide(page)).toBeLessThanOrEqual(0); expect(await inner(page)).toBeLessThanOrEqual(0); await expectAccessible(page);
    await save(page).click(); await expect(dialog(page)).toHaveCount(0); expect(sent).toHaveLength(0); expect(await now()).toBe('+919000011111');
    await button(page).click(); await box(page, 'Phone').focus(); await page.keyboard.press('Tab'); await box(page, 'Name').fill(`Dev ${e.code}`); await box(page, 'Designation').fill('Painter'); await save(page).click(); await expect(dialog(page)).toHaveCount(0); expect(sent).toEqual([{ name: `Dev ${e.code}`, designation: 'Painter' }]); expect(await now()).toBe('+919000011111');
    // Typed and taken out again: still not sent.
    await button(page).click(); await box(page, 'Phone').fill('90'); await box(page, 'Phone').fill(''); await box(page, 'Designation').fill('Fitter'); await save(page).click(); await expect(dialog(page)).toHaveCount(0); expect(sent[1]).toEqual({ designation: 'Fitter' }); expect(await now()).toBe('+919000011111');
    await button(page).click(); await box(page, 'Phone').fill('9000044444'); await save(page).click(); await expect(dialog(page)).toHaveCount(0); expect(await now()).toBe('+919000044444'); await expect(fact(page, 'Phone')).toContainText('••••••4444'); await expect(page.locator('#main')).not.toContainText('9000044444');
  });
});

/* ---------- a colleague changes the same employee while Edit is open ---------- */
async function colleague(baseURL: string, id: string, data: object) {
  const { request } = await import('@playwright/test'); const r = await request.newContext({ baseURL, storageState: stateFor(WRITER) }); await send(r, 'patch', `/hr/employees/${id}`, { id, ...data }); await r.dispose();
}
/** Coming back to the window: the page asks the server again by itself. */
async function comeBack(p: Page, id: string) {
  const again = p.waitForResponse((r) => r.request().method() === 'GET' && r.url().includes(`/api/hr/employees/${id}`)); await p.evaluate(() => window.dispatchEvent(new Event('visibilitychange'))); await again; await p.waitForTimeout(500);
}
for (const who of [WRITER, MASKED]) test.describe(`a colleague’s change, saved by ${who}`, () => {
  test.use({ storageState: stateFor(who) });
  for (const refreshed of [false, true]) test(`841-8 ${who}, ${refreshed ? 'after the page refreshed itself behind the form' : 'with no refresh'}: saving does not undo it`, async ({ page, baseURL }) => {
    const e = await make(baseURL!); const sent = patches(page); await edit(page, e.id); await box(page, 'Designation').fill('Mine');
    const theirs = { name: `Theirs ${e.code}`, phone: '9000055555', joinedOn: '2023-07-08' }; await colleague(baseURL!, e.id, theirs); if (refreshed) await comeBack(page, e.id);
    await expect(box(page, 'Designation'), 'what I typed is still there').toHaveValue('Mine'); N(`${who} refreshed ${refreshed}, form shows`, { name: await box(page, 'Name').inputValue(), phone: await box(page, 'Phone').inputValue() });
    await save(page).click(); await page.waitForTimeout(2000); const after = await stored(baseURL!, e.id); N(`${who} refreshed ${refreshed}`, { sent, after, open: await dialog(page).count(), errors: await errors(page).catch(() => []) });
    expect(after).toEqual({ code: e.code, name: theirs.name, phone: '+919000055555', designation: 'Mine', joinedOn: theirs.joinedOn }); expect(sent).toEqual([{ designation: 'Mine' }]);
    await expect(dialog(page)).toHaveCount(0); await expect(page.getByRole('heading', { level: 1, name: new RegExp(theirs.name) })).toBeVisible();
  });
});
test('841-8 a colleague clears the phone, or changes the code, while Edit is open', async ({ page, baseURL }) => {
  const e = await make(baseURL!); const sent = patches(page); await edit(page, e.id); const c = code(); await colleague(baseURL!, e.id, { phone: null, code: c }); await comeBack(page, e.id); await box(page, 'Name').fill(`Mine ${c}`); await save(page).click(); await expect(dialog(page)).toHaveCount(0);
  expect(await stored(baseURL!, e.id)).toEqual({ code: c, name: `Mine ${c}`, phone: null, designation: 'Mechanic', joinedOn: '2024-04-01' }); expect(sent).toEqual([{ name: `Mine ${c}` }]);
});
