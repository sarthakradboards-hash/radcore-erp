// Test round only, never merged (RAD-277, #1005): Add employee offers the next free code, from the real server. Made-up data; this round's own database.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { as, call, showTheme, sql } from './o3.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';
test.use({ actionTimeout: 15_000, expectedStatuses: [403, 409, 422] });
test.describe.configure({ mode: 'serial', timeout: 180_000 });
const who = () => test.info().project.name, say = (w: string, v: unknown) => console.log(`O1005 ${who()} ${w} => ${JSON.stringify(v)}`);
const dlg = (p: Page) => p.getByRole('dialog'), box = (p: Page) => dlg(p).getByLabel('Employee code'), save = (p: Page) => dlg(p).getByRole('button', { name: 'Add employee', exact: true }).click();
const u = randomUUID().slice(0, 5).toUpperCase();
async function open(p: Page) { await p.goto('/hr/employees'); await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined); const said = p.waitForResponse('**/api/hr/employee-code*'); await p.getByRole('button', { name: 'Add employee' }).first().click(); await expect(dlg(p)).toBeVisible(); await said; await p.waitForTimeout(300); }
/** Only these people in the list; the ones other specs or the seed made are put out of the way under a shape that can't win. */
async function only(codes: string[], left: string[] = []) {
  await sql(`update radcore.employees set code = 'z' || substr(replace(id::text, '-', ''), 1, 17) || 'z'`, [], true);
  const id = (await sql('select id from radcore.users limit 1'))[0]!['id']; expect(id).toBeTruthy();
  for (const c of codes) await call(api, 'post', '/hr/employees', { code: c, name: `Made ${c} ${u}` });
  if (left.length > 0) await sql('update radcore.employees set active = false where code = any($1)', [left], true);
}
let api: Awaited<ReturnType<typeof apiSignIn>>;
test.beforeAll(async ({ baseURL }) => { api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `S HR ${u}` })).email); });
test.afterAll(async () => { await api.dispose(); });

test('1005 what is offered: zeros, people who left, mixed shapes, nobody', async ({ page, baseURL }) => {
  await as(page, baseURL!, 'admin'); const cases: [string, string[], string[], string][] = [
    ['leading zeros', ['EMP-007', 'EMP-009'], [], 'EMP-010'], ['past the width', ['EMP-98', 'EMP-99'], [], 'EMP-100'], ['the highest left', ['E001', 'E002', 'E014'], ['E014'], 'E015'],
    ['the usual shape wins', ['RB-01', 'RB-02', 'RB-03', 'TMP900', 'X-5000'], [], 'RB-04'], ['only digits', ['41', '42'], [], '43'], ['small and capital letters', ['emp-3', 'EMP-4'], [], 'EMP-5'], ['no numbers', ['ASHA', 'RAVI'], [], ''], ['nobody', [], [], '']];
  const got: unknown[] = [], bad: string[] = [];
  for (const [what, codes, left, want] of cases) { await only(codes, left); if (what === 'nobody') { const n = Number((await sql(`select count(*)::int as n from radcore.employees where code !~ '^z.*z$'`))[0]!['n']); expect(n).toBe(0); } await open(page); if (want !== '') await expect(box(page)).toHaveValue(want).catch(() => undefined); const v = await box(page).inputValue(); got.push([what, v]); if (v !== want) bad.push(`${what}: ${v} for ${want}`);
    // Only offered: Escape leaves without a question
    const asked: string[] = [], on = (d: import('@playwright/test').Dialog) => { asked.push(d.message()); void d.accept(); }; page.on('dialog', on); await page.keyboard.press('Escape'); await expect(dlg(page)).toHaveCount(0); page.off('dialog', on); if (asked.length > 0) bad.push(`${what}: Escape asked "${asked[0]}"`); }
  say('offered', got); expect(bad).toEqual([]);
});
test('1005 the offer saved as it is, and the next one after it', async ({ page, baseURL }) => {
  await as(page, baseURL!, 'admin'); await only(['EMP-007', 'EMP-008']); await open(page); await expect(box(page)).toHaveValue('EMP-009'); await expect(box(page)).toBeFocused(); say('selected on opening', await box(page).evaluate((e) => (e as HTMLInputElement).selectionEnd! - (e as HTMLInputElement).selectionStart!));
  await page.setViewportSize({ width: 320, height: 640 }); await expectAccessible(page); expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0); await showTheme(page, 'dark'); await expectAccessible(page); await showTheme(page, 'light'); await page.setViewportSize({ width: 1280, height: 720 });
  await dlg(page).getByLabel('Name').fill(`Offered ${u}`); await save(page); await expect(page).toHaveURL(/\/hr\/employees\/[0-9a-f-]{36}/); await expect(page.locator('#main')).toContainText('EMP-009'); expect((await sql('select name from radcore.employees where code = $1', ['EMP-009']))[0]?.['name']).toBe(`Offered ${u}`);
  await open(page); await expect(box(page)).toHaveValue('EMP-010');
});
test('1005 two people with the form open: the second is refused in words and keeps everything', async ({ page, baseURL, browser }) => {
  await as(page, baseURL!, 'admin'); await only(['EMP-020']); const other = await browser.newPage({ baseURL: baseURL! }); await as(other, baseURL!, 'admin'); await open(page); await open(other); await expect(box(page)).toHaveValue('EMP-021'); await expect(box(other)).toHaveValue('EMP-021');
  await dlg(other).getByLabel('Name').fill(`First ${u}`); await save(other); await expect(other).toHaveURL(/\/hr\/employees\/[0-9a-f-]{36}/); await other.close();
  const typed: [string, string][] = [['Name', `Second ${u}`], ['Phone', '9812345670'], ['Email', `made.${u.toLowerCase()}@e2e.test`], ['Designation', 'Fitter']]; for (const [l, v] of typed) await dlg(page).getByLabel(l).fill(v);
  await save(page); await expect(box(page)).toHaveAttribute('aria-invalid', 'true'); say('the second is told', (await dlg(page).innerText()).replace(/\s+/g, ' ').slice(0, 400)); for (const [l, v] of typed) await expect(dlg(page).getByLabel(l)).toHaveValue(v); await expect(box(page)).toHaveValue('EMP-021'); await expect(box(page)).toBeFocused();
  const use = dlg(page).getByRole('button', { name: 'Use EMP-022' }); await expect(use).toBeVisible(); await page.setViewportSize({ width: 320, height: 640 }); await expectAccessible(page); if (who() !== 'webkit') await page.screenshot({ path: `e2e/shots/1005-taken-${who()}.png` }).catch(() => undefined); await page.setViewportSize({ width: 1280, height: 720 });
  await use.click(); await expect(box(page)).toHaveValue('EMP-022'); await expect(use).toHaveCount(0); say('cursor after Use', await page.evaluate(() => `${document.activeElement?.tagName} ${(document.activeElement as HTMLInputElement).name ?? ''}`)); await expect.soft(box(page), 'the cursor after Use').toBeFocused(); for (const [l, v] of typed) await expect(dlg(page).getByLabel(l)).toHaveValue(v);
  await save(page); await expect(page).toHaveURL(/\/hr\/employees\/[0-9a-f-]{36}/); expect((await sql('select name from radcore.employees where code = $1', ['EMP-022']))[0]?.['name']).toBe(`Second ${u}`);
});
test('1005 a slow answer never goes over typing, and leaving with typing asks', async ({ page, baseURL }) => {
  await as(page, baseURL!, 'admin'); await only(['EMP-030']); let go = () => {}; const held = new Promise<void>((d) => { go = d; }); await page.route('**/api/hr/employee-code*', async (r) => { await held; await r.continue(); });
  await page.goto('/hr/employees'); await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined); await page.getByRole('button', { name: 'Add employee' }).first().click(); await expect(box(page)).toHaveValue(''); await expectAccessible(page); await box(page).pressSequentially('MY'); const said = page.waitForResponse('**/api/hr/employee-code*'); go(); await said; await page.waitForTimeout(500); await expect(box(page)).toHaveValue('MY'); await page.keyboard.type('-7'); await expect(box(page)).toHaveValue('MY-7');
  let asked = 0; page.once('dialog', (d) => { asked += 1; void d.dismiss(); }); await page.keyboard.press('Escape'); await page.waitForTimeout(300); expect(asked, 'leaving with a typed code asks').toBe(1); await expect(box(page)).toHaveValue('MY-7'); page.once('dialog', (d) => void d.accept()); await page.keyboard.press('Escape'); await expect(dlg(page)).toHaveCount(0);
  // Typing in another box before the answer: the offer still comes, and the cursor stays
  let go2 = () => {}; const held2 = new Promise<void>((d) => { go2 = d; }); await page.unroute('**/api/hr/employee-code*'); await page.route('**/api/hr/employee-code*', async (r) => { await held2; await r.continue(); }); await page.reload(); await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined); await page.getByRole('button', { name: 'Add employee' }).first().click(); const name = dlg(page).getByLabel('Name'); await name.click(); await page.keyboard.type('Asha'); go2(); await expect(box(page)).toHaveValue('EMP-031'); await page.keyboard.type(' Rao'); await expect(name).toHaveValue('Asha Rao'); await expect(name).toBeFocused(); page.once('dialog', (d) => void d.accept()); await page.keyboard.press('Escape'); await expect(dlg(page)).toHaveCount(0);
});
test('1005 correcting someone offers no code, and without the right there is no read', async ({ page, baseURL }) => {
  await only(['EMP-040']); await as(page, baseURL!, 'admin'); const asked: string[] = []; page.on('request', (r) => { if (r.url().includes('/hr/employee-code')) asked.push(r.url()); }); const id = String((await sql('select id from radcore.employees where code = $1', ['EMP-040']))[0]!['id']); await page.goto(`/hr/employees/${id}`); await page.getByRole('button', { name: 'Edit', exact: true }).first().click(); await expect(box(page)).toHaveValue('EMP-040'); await page.waitForTimeout(600); await expect(box(page)).toHaveValue('EMP-040'); expect(asked).toEqual([]);
  await seedRole('l_hr_reads', `E2E reads employees ${u}`, ['session:read', 'employees:read']); const reader = await apiSignIn(baseURL!, (await seedPerson('l_hr_reads', { name: `Reads ${u}` })).email); expect((await reader.get('/api/hr/employee-code')).status()).toBe(403); await reader.dispose();
});
