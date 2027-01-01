// Test round only, never merged (RAD-277, #1017): the recovery codes step, on the page and in the signed-out dialog, and My account. Made-up people.
import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, changePerson, codeFor, password, rememberSecret, seedPerson, withDb, type Person } from './people.ts';
import { submitPassword } from './sign-in-steps.ts';

test.use({ expectedStatuses: [401, 422], actionTimeout: 15_000 }); // the signed-out /me read, refused codes and passwords
test.describe.configure({ mode: 'default', timeout: 240_000 });
const N = (what: string, v: unknown) => console.log(`VA ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const APP = 'Code from your authenticator app', SAVED = 'I’ve saved them, continue', WIDTHS = [1366, 390, 320];
const theme = (page: Page, v: string) => page.evaluate((x) => { document.documentElement.dataset['theme'] = x; }, v);
const saved = (on: Page | Locator) => on.getByRole('button', { name: SAVED });

/** The password, then the QR step; answers the new secret's address, as a phone would read it. */
async function toEnrol(page: Page, on: Page | Locator, who: Person): Promise<string> {
  const started = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/sign-in/second-factor/enrolment');
  await submitPassword(on, who.email); const { otpauthUri } = (await (await started).json()) as { otpauthUri: string };
  await expect(on.getByRole('img', { name: /QR code/ })).toBeVisible(); return otpauthUri;
}
async function toCodes(page: Page, on: Page | Locator, who: Person): Promise<string[]> {
  rememberSecret(who.email, await toEnrol(page, on, who)); await on.getByLabel(APP).fill(await codeFor(who.email)); await on.getByRole('button', { name: 'Turn on and continue' }).click();
  await expect(on.locator('.recovery-codes li')).toHaveCount(10); return (await on.locator('.recovery-codes code').allInnerTexts()).map((c) => c.trim());
}
/** What the step looks like, never a code itself: each code whole and seen, none over another, and the button's box. */
const look = (page: Page) => page.evaluate(() => {
  const el = document.querySelector('.recovery-codes')!, box = el.closest('.kit-card, .kit-dialog')!, b = el.querySelector('button')!, wide = (x: Element) => x.scrollWidth - x.clientWidth;
  const rects = [...el.querySelectorAll('code, button')].map((x) => x.getBoundingClientRect()), card = box.getBoundingClientRect(), cs = getComputedStyle(box);
  const whole = [...el.querySelectorAll('code')].every((c) => { c.scrollIntoView({ block: 'center' }); const r = c.getBoundingClientRect(); return c.getClientRects().length === 1 && r.left >= card.left && r.right <= card.right && [r.left + 2, r.right - 2].every((x) => c.contains(document.elementFromPoint(x, r.top + r.height / 2))); });
  const apart = rects.every((r, i) => rects.every((o, j) => i === j || r.right <= o.left + 0.5 || o.right <= r.left + 0.5 || r.bottom <= o.top + 0.5 || o.bottom <= r.top + 0.5));
  b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(), inner = card.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
  return { whole, apart, page: wide(document.documentElement), box: wide(box), font: parseFloat(getComputedStyle(el.querySelector('code')!).fontSize), button: { width: Math.round(r.width), of: Math.round(inner), height: Math.round(r.height), fromLeft: Math.round(r.left - card.left), fromRight: Math.round(card.right - r.right) } };
});
/** Nothing the browser keeps or shows holds a code. */
async function nowhere(page: Page, codes: string[], where: string) {
  const kept = await page.evaluate(async () => JSON.stringify([document.documentElement.outerHTML, { ...localStorage }, { ...sessionStorage }, document.cookie, location.href, history.state, 'databases' in indexedDB ? (await indexedDB.databases()).map((d) => d.name) : []]));
  expect(codes.filter((c) => kept.includes(c)).length, `codes found: ${where}`).toBe(0); await expect(page.locator('.recovery-codes')).toHaveCount(0);
}

test('a1 the codes are whole and the button full width, in light and dark; then they are never shown again', async ({ page, browser }) => {
  const who = await seedPerson('owner'); await page.setViewportSize({ width: 1366, height: 768 }); const first = await page.goto('/sign-in'); N('the page may be kept by the browser', first?.headers()['cache-control'] ?? null);
  for (const width of WIDTHS) { await page.setViewportSize({ width, height: 700 }); N(`Sign in button ${width}`, await page.getByRole('button', { name: 'Sign in', exact: true }).evaluate((b) => ({ width: Math.round(b.getBoundingClientRect().width), of: b.parentElement!.clientWidth }))); }
  const codes = await toCodes(page, page, who); expect(new Set(codes).size).toBe(10); expect(codes.every((c) => /^\S{8,32}$/.test(c))).toBe(true);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Save your recovery codes'); N('tab title', await page.title()); N('focus on arriving', await page.evaluate(() => document.activeElement?.tagName ?? null));
  for (const mode of ['light', 'dark']) { await theme(page, mode); for (const width of WIDTHS) { await page.setViewportSize({ width, height: 700 }); const l = await look(page); N(`page ${mode} ${width}`, l); expect(l).toMatchObject({ whole: true, apart: true, page: 0, box: 0 }); expect.soft(l.button.of - l.button.width, `codes ${mode} ${width}: the button’s width short of the card’s`).toBeLessThanOrEqual(1); expect(l.button.height).toBeGreaterThanOrEqual(40); await expectAccessible(page); } }
  N('the foot', await page.locator('.recovery-codes .kit-form-foot').evaluate((e) => { const c = getComputedStyle(e); return { display: c.display, justify: c.justifyContent, columns: c.gridTemplateColumns, width: e.clientWidth }; }));
  const answers: Promise<string>[] = []; page.context().on('response', (r) => { if (r.url().includes('/api/')) answers.push(r.text().catch(() => '')); });
  await saved(page).focus(); await page.keyboard.press('Enter'); await expect(page.getByText(`Signed in as ${who.name}`)).toBeVisible({ timeout: 15_000 }); await nowhere(page, codes, 'home');
  await page.goBack(); await page.waitForLoadState('networkidle'); N('after Back', { path: new URL(page.url()).pathname, heading: await page.getByRole('heading', { level: 1 }).allInnerTexts() }); await nowhere(page, codes, 'Back');
  await page.reload(); await nowhere(page, codes, 'reload'); await page.goForward().catch(() => null); await nowhere(page, codes, 'Forward');
  for (const path of ['/sign-in', '/account/password', '/account/sessions']) { await page.goto(path); await page.waitForLoadState('networkidle'); await nowhere(page, codes, path); }
  const other = await browser.newContext(); try { const p = await other.newPage(); await p.goto('/sign-in'); await submitPassword(p, who.email); await p.getByLabel(APP).fill(await codeFor(who.email)); await p.getByRole('button', { name: 'Continue', exact: true }).click(); await expect(p.getByText(`Signed in as ${who.name}`)).toBeVisible({ timeout: 15_000 }); await nowhere(p, codes, 'the next sign-in'); } finally { await other.close(); }
  const said = (await Promise.all(answers)).join('\n'); expect(codes.filter((c) => said.includes(c)).length, 'codes in a later answer').toBe(0);
});
test('a2 leaving at the QR code starts again with a new one, and the first one’s code is refused', async ({ page }) => {
  const who = await seedPerson('admin'); await page.goto('/sign-in'); const old = await toEnrol(page, page, who); await page.reload(); await expect(page.getByLabel('Email address')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in'); const now = await toEnrol(page, page, who); expect(now === old).toBe(false);
  rememberSecret(who.email, old); await page.getByLabel(APP).fill(await codeFor(who.email)); await page.getByRole('button', { name: 'Turn on and continue' }).click(); await expect(page.getByRole('alert').filter({ hasText: /didn’t work/ })).toBeVisible(); await expect(page.locator('.recovery-codes')).toHaveCount(0);
  rememberSecret(who.email, now); await page.getByLabel(APP).fill(await codeFor(who.email)); await page.getByRole('button', { name: 'Turn on and continue' }).click(); await expect(page.locator('.recovery-codes li')).toHaveCount(10);
});
test('a3 leaving at the codes without pressing the button: signed in, the codes are gone from the screen, and still work', async ({ page, browser }) => {
  const who = await seedPerson('owner'); await page.goto('/sign-in'); const codes = await toCodes(page, page, who); let asked = false; page.on('dialog', (d) => { asked = true; void d.accept(); });
  await page.reload(); await page.waitForLoadState('networkidle'); N('reloaded at the codes', { asked, heading: await page.getByRole('heading', { level: 1 }).allInnerTexts() }); await nowhere(page, codes, 'reload at the codes');
  await page.goto('/'); await expect(page.getByText(`Signed in as ${who.name}`)).toBeVisible({ timeout: 15_000 });
  const other = await browser.newContext(); try { const p = await other.newPage(); await p.goto('/sign-in'); await submitPassword(p, who.email); await p.getByRole('button', { name: 'Use a recovery code instead' }).click(); await p.getByLabel('Recovery code').fill(codes[9]!); await p.getByRole('button', { name: 'Continue', exact: true }).click(); await expect(p.getByText(`Signed in as ${who.name}`)).toBeVisible({ timeout: 15_000 }); await nowhere(p, codes, 'signed in with one'); } finally { await other.close(); }
});
test('a4 the same step in the signed-out dialog: codes whole, the button reachable, and what was typed is kept', async ({ page, baseURL }) => {
  const who = await seedPerson('owner'), api = await apiSignIn(baseURL!, who.email); await page.context().addCookies((await api.storageState()).cookies); await api.dispose();
  await page.setViewportSize({ width: 1366, height: 768 }); await page.goto('/account/password'); await page.getByLabel('Current password').fill(password()); const typed = `a brand new long password ${randomUUID()}`; await page.getByLabel('New password').fill(typed);
  // An admin removed their authenticator (a lost phone), which ends their sessions.
  await withDb(async (db) => { await db.query('delete from radcore.recovery_codes where user_id = $1', [who.id]); await db.query('delete from radcore.second_factors where user_id = $1', [who.id]); await db.query("update radcore.sessions set ended_at = now(), ended_reason = 'sign_out' where user_id = $1 and ended_at is null", [who.id]); });
  await page.getByRole('button', { name: 'Change password' }).click(); const d = page.getByRole('dialog'); await expect(d).toBeVisible(); const codes = await toCodes(page, d, who); N('dialog headings', await d.getByRole('heading').allInnerTexts());
  const seen: unknown[] = []; for (const mode of ['light', 'dark']) { await theme(page, mode); for (const width of WIDTHS) { await page.setViewportSize({ width, height: 700 }); const l = await look(page); N(`dialog ${mode} ${width}`, l); seen.push(l); expect.soft(l).toMatchObject({ whole: true, apart: true, page: 0, box: 0 }); expect.soft(l.button.height).toBeGreaterThanOrEqual(40); expect.soft(l.button.fromRight, 'the button stands on the right').toBeLessThanOrEqual(40); await expectAccessible(page); } }
  await saved(d).focus(); await page.keyboard.press('Enter'); await expect(d).toHaveCount(0); await expect(page.getByLabel('New password')).toHaveValue(typed); await nowhere(page, codes, 'after the dialog');
});
test('a5 My account: change the password and end another session by keyboard, light and dark, 320 to 1366', async ({ page, baseURL }) => {
  const who = await seedPerson('sales'), api = await apiSignIn(baseURL!, who.email); await changePerson(page, (await api.storageState()).cookies); await api.dispose();
  const others = [await apiSignIn(baseURL!, who.email), await apiSignIn(baseURL!, who.email)]; const main = page.locator('#main');
  const widths = async (what: string) => { for (const mode of ['light', 'dark']) { await theme(page, mode); for (const width of WIDTHS) { await page.setViewportSize({ width, height: 768 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} ${mode} ${width}`).toBeLessThanOrEqual(0); const short = await main.getByRole('button').evaluateAll((all) => all.filter((b) => b.getClientRects().length > 0).map((b) => b.getBoundingClientRect()).filter((r) => r.height < 40 || r.left < 0 || r.right > innerWidth + 0.5).length); expect(short, `${what} ${mode} ${width}: buttons too small or off the side`).toBe(0); await expectAccessible(page); } } await page.setViewportSize({ width: 1366, height: 768 }); };
  await page.goto('/account/sessions'); await expect(main.getByRole('heading', { level: 1 })).toHaveText('Where you’re signed in'); await expect(main.getByText('This device')).toHaveCount(1); const end = main.getByRole('button', { name: /^End the session on/ }); await expect(end).toHaveCount(2); await widths('sessions');
  await end.first().focus(); await page.keyboard.press('Enter'); await expect(end).toHaveCount(1); N('sessions left', (await main.locator('.session-list li').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ')));
  await page.goto('/account/password'); await expect(main.getByRole('heading', { level: 1 })).toHaveText('Change your password'); await expect(page.getByRole('form', { name: 'Change your password' })).toBeVisible(); await widths('password');
  const now = page.getByLabel('Current password'), next = page.getByLabel('New password'), go = async () => { await next.press('Enter'); };
  await now.fill(password()); await next.fill('short'); await go(); await expect(next).toHaveAttribute('aria-invalid', 'true'); N('a short one', (await main.innerText()).replace(/\s+/g, ' ')); await expectAccessible(page);
  const fresh = `correct horse ${randomUUID()}`; await now.fill('not my password at all'); await next.fill(fresh); await go(); await expect(main.getByRole('alert').or(main.locator('[aria-invalid="true"]')).first()).toBeVisible(); await expect(now, 'a refused change keeps what was typed').toHaveValue('not my password at all'); await expect(next).toHaveValue(fresh); N('a wrong one', (await main.innerText()).replace(/\s+/g, ' '));
  await now.fill(password()); await next.fill(fresh); await go(); await expect(main.getByText('Your password is changed. Other devices signed out: 1.')).toBeVisible(); await expect(now).toHaveValue(''); await expect(next).toHaveValue(''); await expect(main.locator('[aria-invalid="true"], .kit-field-error')).toHaveCount(0); await page.waitForTimeout(500); await expect(main.getByText('Your password is changed. Other devices signed out: 1.')).toBeVisible(); N('after a change, the focus is on', await page.evaluate(() => document.activeElement?.getAttribute('name') ?? document.activeElement?.tagName)); await expectAccessible(page);
  for (const o of others) { expect((await o.get('/api/me')).status()).toBe(401); await o.dispose(); }
});
