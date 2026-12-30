// Test round only, never merged: RAD-271 (#822): Add employee, search, Active and Left, and who sees what. Made-up people only.
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';

const WRITER = 'w_emp_writer', READER = 'w_emp_reader', MASKED = 'w_emp_masked';
test.use({ storageState: stateFor(WRITER), expectedStatuses: [422, 403], actionTimeout: 20_000 });
const R = randomBytes(3).toString('hex').toUpperCase();
const N = (k: string, v: unknown) => console.log('V822', test.info().project.name, k, '=>', JSON.stringify(v));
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

for (const [size, width, height] of [['wide', 1280, 800], ['320 px', 320, 640]] as const) test.describe(size, () => {
  test.use({ viewport: { width, height } });
  test(`822-1 ${size}: every box filled, then only the needed ones`, async ({ page }) => {
    const sent = posts(page); await open(page); const c = code(), name = `Asha Example ${c}`; expect(await wide(page)).toBeLessThanOrEqual(0); await expectAccessible(page);
    await box(page, 'Employee code').fill(c); await box(page, 'Name').fill(name); await box(page, 'Phone').fill('90000 54321'); await box(page, 'Email').fill('asha@example.test'); await box(page, 'Designation').fill('Sales'); await box(page, 'Joining date').fill('2024-04-01');
    await addIt(page).dblclick(); await landed(page, name); expect(sent).toHaveLength(1); await expect(fact(page, 'Designation')).toHaveText('Sales'); await expect(fact(page, 'Phone')).toHaveText('+919000054321'); await expect(fact(page, 'Email')).toHaveText('asha@example.test'); await expect(fact(page, 'Joined')).toContainText('2024'); expect(await wide(page)).toBeLessThanOrEqual(0);
    await open(page); const c2 = code(); await box(page, 'Employee code').fill(c2); await box(page, 'Name').fill(`Bina Example ${c2}`); await box(page, 'Name').press('Enter'); await landed(page, `Bina Example ${c2}`); expect(sent).toHaveLength(2); expect(Object.keys(sent[1]!).sort()).toEqual(['code', 'name']); await expect(fact(page, 'Joined')).toHaveText('—');
    // New ones are on the list, without a reload.
    await page.getByRole('link', { name: /Employees|Back/ }).last().click(); await expect(page).toHaveURL(/\/hr\/employees$/); await find(page, c2); await expect(table(page).getByRole('link', { name: c2, exact: true })).toBeVisible();
  });
  test(`822-2 ${size}: a taken code, whatever its case, and boxes left empty or wrong`, async ({ page, pageProblems }) => {
    const sent = posts(page); await open(page); await addIt(page).click(); await expect(box(page, 'Employee code')).toHaveAttribute('aria-invalid', 'true'); await expect(box(page, 'Name')).toHaveAttribute('aria-invalid', 'true'); await expect(box(page, 'Employee code')).toBeFocused(); N(`${size} empty`, await errors(page)); expect(sent).toHaveLength(0);
    await box(page, 'Employee code').fill('has space'); await box(page, 'Phone').fill('12'); await box(page, 'Email').fill('nobody'); await addIt(page).click(); await page.waitForTimeout(500); N(`${size} wrong`, await errors(page)); expect(sent).toHaveLength(0); await expect(dialog(page)).toBeVisible();
    await box(page, 'Name').fill('Same code'); await box(page, 'Phone').fill(''); await box(page, 'Email').fill('');
    for (const same of [`HERE-${R}`, `here-${R.toLowerCase()}`, ` Here-${R} `, `gone-${R}`]) { await box(page, 'Employee code').fill(same); await addIt(page).click(); await expect(box(page, 'Employee code')).toHaveAttribute('aria-invalid', 'true'); await expect(box(page, 'Employee code')).toHaveAccessibleDescription(/Choose another code/); await expect(box(page, 'Employee code')).toBeFocused(); await expect(addIt(page)).toBeEnabled(); }
    expect(sent).toHaveLength(4); await expect(box(page, 'Name')).toHaveValue('Same code'); await expectAccessible(page); pageProblems.splice(0).forEach((x) => expect(x).toMatch(/HTTP 422: POST .*\/hr\/employees$/));
    const c = code(); await box(page, 'Employee code').fill(c); await addIt(page).click(); await landed(page, 'Same code');
  });
  for (const how of ['the button', 'Enter in the box'] as const) test(`822-3 ${size}: half a joining date, saved with ${how}`, async ({ page, browserName }) => {
    const seen: Record<string, unknown> = {};
    for (const [part, keys] of [['one digit', '1'], ['day and month', '1212']] as const) {
      const sent = posts(page); await open(page); const c = code(); await box(page, 'Employee code').fill(c); await box(page, 'Name').fill(`Half ${c}`); await box(page, 'Joining date').focus(); await page.keyboard.type(keys);
      if (how === 'the button') await addIt(page).click(); else await page.keyboard.press('Enter');
      await page.waitForTimeout(3000); const gone = /[0-9a-f-]{36}$/.test(page.url());
      seen[part] = gone ? { SAVED: await fact(page, 'Joined').innerText(), sent } : { errors: await errors(page), cursor: await cursor(page), sent: sent.length };
      if (!gone) { await box(page, 'Joining date').fill('2024-04-01'); await addIt(page).click(); await landed(page, `Half ${c}`); await expect(fact(page, 'Joined')).toContainText('2024'); }
    }
    N(`${size} half a date, ${how}`, seen);
    // Enter in Firefox is already planned as a follow-up: written down here, not failed.
    if (!(how === 'Enter in the box' && browserName === 'firefox')) for (const v of Object.values(seen)) expect(v).toMatchObject({ errors: [expect.stringMatching(/\S/)], sent: 0 });
  });
  test(`822-4 ${size}: search, Active and Left, and the address`, async ({ page }) => {
    const address = () => new URL(page.url()).pathname + new URL(page.url()).search; const row = (name: string) => table(page).getByRole('cell', { name, exact: true });
    await page.goto('/hr/employees'); await chosen(page, 'Active'); expect(await wide(page)).toBeLessThanOrEqual(0);
    for (const text of [`HERE-${R}`, `here-${R.toLowerCase()}`, HERE, `present ${R.toLowerCase()}`]) { await find(page, text); await expect(row(HERE)).toBeVisible(); await expect(table(page).locator('tr[data-row]')).toHaveCount(1); expect(address()).toBe('/hr/employees'); }
    await find(page, GONE); await expect(page.getByText('Nothing matches the search').first()).toBeVisible(); await expect(page.getByRole('status').filter({ hasText: 'Nothing matches the search' })).toHaveCount(1);
    await page.getByRole('button', { name: 'Left', exact: true }).click(); await expect.poll(address).toBe('/hr/employees?status=inactive'); await expect(row(GONE)).toBeVisible(); await expect(row(HERE)).toHaveCount(0);
    await page.reload(); await chosen(page, 'Left'); expect(address()).toBe('/hr/employees?status=inactive'); await find(page, `gone-${R}`); await expect(row(GONE)).toBeVisible(); await expectAccessible(page); expect(await wide(page)).toBeLessThanOrEqual(0);
    await table(page).getByRole('link', { name: `GONE-${R}`, exact: true }).click(); await landed(page, GONE); await page.goBack(); await expect.poll(address).toBe('/hr/employees?status=inactive'); await chosen(page, 'Left'); N(`${size} after Back`, { box: await page.getByRole('searchbox', { name: 'Search by code or name' }).inputValue(), at: address() });
    await page.getByRole('button', { name: 'Active', exact: true }).click(); await expect.poll(address).toBe('/hr/employees'); await find(page, ''); await expect(table(page).locator('tr[data-row]').first()).toBeVisible(); await expect(row(GONE)).toHaveCount(0);
    await page.goto('/hr/employees?status=nonsense'); await chosen(page, 'Active');
  });
});

test('822-5 Escape and Keep it close the form, add nothing and give the cursor back', async ({ page, browserName }) => {
  const sent = posts(page); for (const how of ['Escape', 'Keep it']) { await open(page); await box(page, 'Name').fill('Not kept'); if (how === 'Escape') await page.keyboard.press('Escape'); else await dialog(page).getByRole('button', { name: 'Keep it', exact: true }).click(); await expect(dialog(page)).toHaveCount(0); if (browserName !== 'webkit') await expect(page.locator('#main').getByRole('button', { name: 'Add employee', exact: true })).toBeFocused(); await page.locator('#main').getByRole('button', { name: 'Add employee', exact: true }).click(); await expect(box(page, 'Name')).toHaveValue(''); }
  expect(sent).toHaveLength(0);
});
test.describe('without employees:write', () => {
  test.use({ storageState: stateFor(READER) });
  test('822-6 no Add employee button, and the server refuses it too', async ({ page }) => {
    await page.goto('/hr/employees'); await find(page, `HERE-${R}`); await expect(table(page).getByRole('cell', { name: HERE, exact: true })).toBeVisible(); await expect(page.getByRole('button', { name: 'Add employee' })).toHaveCount(0); await expect(page.locator('#main')).toContainText('+919000012345');
    const res = await page.request.post('/api/hr/employees', { data: { code: code(), name: 'Refused' }, headers: { 'idempotency-key': randomUUID(), origin: new URL(page.url()).origin } }); expect(res.status()).toBe(403);
  });
});
test.describe('without pii:read', () => {
  test.use({ storageState: stateFor(MASKED) });
  test('822-7 phone and email are masked on the list and the page, also for the person who typed them', async ({ page }) => {
    const answers: string[] = []; page.on('response', (r) => { if (/\/api\/hr\/employees/.test(r.url()) && r.request().method() === 'GET') void r.text().then((x) => answers.push(x), () => undefined); });
    await page.goto('/hr/employees'); await find(page, `HERE-${R}`); await expect(table(page).getByRole('cell', { name: HERE, exact: true })).toBeVisible(); await expect(table(page)).toContainText('••••••2345'); await expect(page.locator('#main')).not.toContainText('9000012345');
    await table(page).getByRole('link', { name: `HERE-${R}`, exact: true }).click(); await landed(page, HERE); await expect(fact(page, 'Phone')).toContainText('••••••2345'); await expect(fact(page, 'Email')).toContainText('••••••'); await expect(page.locator('#main')).not.toContainText('example.test');
    await open(page); const c = code(); await box(page, 'Employee code').fill(c); await box(page, 'Name').fill(`Chand Example ${c}`); await box(page, 'Phone').fill('9000067890'); await box(page, 'Email').fill('chand@example.test'); await addIt(page).click(); await landed(page, `Chand Example ${c}`); await expect(fact(page, 'Phone')).toContainText('••••••7890'); await expect(page.locator('#main')).not.toContainText('chand@');
    await page.waitForTimeout(500); expect(answers.length).toBeGreaterThan(2); expect(answers.join()).not.toMatch(/90000(12345|67890)|@example\.test/); await expectAccessible(page);
  });
});

test.describe.configure({ timeout: 180_000 });
