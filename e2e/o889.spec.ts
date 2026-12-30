// Test round only, never merged (RAD-277, #889): the signed-out pages. Made-up data.
import { createHash, randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, sql } from './o3.ts';
import { apiSignIn, codeFor, password, rememberSecret, seedPerson } from './people.ts';
import { submitPassword } from './sign-in-steps.ts';
test.use({ expectedStatuses: [401, 422], actionTimeout: 15_000 });
test.describe.configure({ timeout: 180_000 });
const say = (what: string, v: unknown) => console.log(`O889 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const shot = async (p: Page, name: string) => { if (test.info().project.name !== 'webkit') await p.screenshot({ path: `e2e/shots/889-${test.info().project.name}-${name}.png`, fullPage: true }); };
/** The box or button with the cursor, by its label. */
const at = (p: Page) => p.evaluate(() => { const e = document.activeElement as HTMLInputElement | null; return e === null || e === document.body ? 'BODY' : (e.labels?.[0]?.textContent ?? e.textContent ?? '').trim().slice(0, 50); });
const wrong = (p: Page) => p.evaluate(() => {
  const out: string[] = [], over = document.documentElement.scrollWidth - document.documentElement.clientWidth; if (over > 0) out.push(`page scrolls sideways by ${over}`);
  const card = (document.querySelector('.auth-page .kit-card') ?? document.querySelector('[role=dialog]'))!.getBoundingClientRect();
  const parts = [...document.querySelectorAll<HTMLElement>('.auth-page :is(h1, p, input, button, a, svg, img, li, code), [role=dialog] :is(h2, p, input, button, a)')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; });
  for (const e of parts) { const r = e.getBoundingClientRect(), n = `${e.tagName} ${(e.textContent ?? '').slice(0, 30)}`;
    if (e.closest('.kit-card, [role=dialog]') !== null && (r.left < card.left - 1 || r.right > card.right + 1)) out.push(`${n} sticks out of the card`);
    if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && !e.matches('a, code, svg')) out.push(`${n} cut off ${e.scrollWidth}/${e.clientWidth}`);
    if (e.matches('button, input') && r.height < 24) out.push(`${n} only ${r.height} high`);
    for (const o of parts) if (o !== e && !e.contains(o) && !o.contains(e) && e.matches('input, button, a') && o.matches('input, button, a')) { const q = o.getBoundingClientRect(); if (r.left < q.right - 2 && q.left < r.right - 2 && r.top < q.bottom - 2 && q.top < r.bottom - 2) out.push(`${n} overlaps ${o.tagName}`); } }
  // The list's numbers are drawn left of each li (about 30 px), so a code must end before the next column's numbers.
  const codes = [...document.querySelectorAll<HTMLElement>('.recovery-codes li')].map((li) => { const g = document.createRange(); g.selectNodeContents(li); return { t: li.textContent ?? '', l: g.getBoundingClientRect().left, r: g.getBoundingClientRect().right }; });
  for (const a of codes) for (const b of codes) if (b.l > a.l + 20 && a.r > b.l - 30) out.push(`recovery code ${a.t} runs into the next column's number`);
  return [...new Set(out)];
});
async function look(p: Page, name: string, found: string[]) {
  for (const [w, h] of [[1366, 768], [768, 1024], [320, 640]] as const) for (const scheme of ['light', 'dark'] as const) {
    await p.setViewportSize({ width: w, height: h }); await p.emulateMedia({ colorScheme: scheme }); await p.waitForTimeout(150);
    if (scheme === 'light') for (const x of await wrong(p)) found.push(`${name} ${w}: ${x}`);
    if (w !== 768) await expectAccessible(p);
    if (scheme === 'light' || w === 1366) await shot(p, `${name}-${w}-${scheme}`);
  }
  await p.emulateMedia({ colorScheme: 'light' }); await p.setViewportSize({ width: 1366, height: 768 });
}
const link = async (table: 'invites' | 'password_resets', userId: string) => { const token = randomBytes(32).toString('base64url');
  await sql(`insert into radcore.${table} (user_id, token_hash, expires_at) values ($1, $2, now() + interval '1 hour')`, [userId, createHash('sha256').update(token).digest('hex')]); return token; };

test('889 sign in by keyboard, a wrong password first, back to the page asked for', async ({ page }) => {
  const found: string[] = [], who = await seedPerson('sales');
  await page.goto('/sign-in?next=%2Fcrm%2Fleads'); await expect(page.getByLabel('Email address')).toBeFocused();
  expect(await page.getByRole('main').count()).toBe(1); expect(await page.getByRole('heading', { level: 1 }).allInnerTexts()).toEqual(['Sign in']);
  await look(page, 'sign-in', found);
  await page.keyboard.press('Enter'); await page.waitForTimeout(400); say('empty: cursor and words', [await at(page), await page.locator('.auth-page').innerText()]); await look(page, 'sign-in-empty', found);
  await page.getByLabel('Email address').focus(); await page.keyboard.type(who.email); await page.keyboard.press('Tab'); expect(await at(page)).toBe('Password');
  await page.keyboard.type('not the password at all'); await page.keyboard.press('Enter');
  await expect(page.getByRole('alert').first()).toBeVisible(); await page.waitForTimeout(400);
  say('wrong password: cursor, says', [await at(page), await page.getByRole('alert').allInnerTexts()]); await expect(page.getByLabel('Email address')).toHaveValue(who.email); await look(page, 'sign-in-refused', found);
  const order: string[] = []; await page.getByLabel('Email address').focus(); for (let i = 0; i < 4; i += 1) { order.push(await at(page)); await page.keyboard.press('Tab'); } say('tab order', order);
  await page.getByLabel('Password', { exact: true }).fill(password()); await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/crm\/leads$/); await expect(page.getByText(`Signed in as ${who.name}`)).toBeAttached();
  expect(found).toEqual([]);
});
test('889 the authenticator: first time, then a code, a recovery code, and in the signed-out dialog', async ({ page, browser, baseURL }) => {
  const found: string[] = [], who = await seedPerson('owner');
  await page.goto('/sign-in'); const started = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/sign-in/second-factor/enrolment');
  await submitPassword(page, who.email); rememberSecret(who.email, ((await (await started).json()) as { otpauthUri: string }).otpauthUri);
  await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible(); await page.waitForTimeout(500); await expect(page.getByLabel('Code from your authenticator app')).not.toBeFocused(); expect(await page.evaluate(() => window.scrollY)).toBe(0);
  say('first time: in view', await page.evaluate(() => ({ scrolled: window.scrollY, h1: document.querySelector('h1')!.getBoundingClientRect().top })));
  await look(page, 'enrol', found);
  await page.setViewportSize({ width: 320, height: 640 }); await page.getByLabel('Code from your authenticator app').fill('888888'); const w = await page.getByLabel('Code from your authenticator app').evaluate((e) => [e.scrollWidth, e.clientWidth]); expect(w[0]!).toBeLessThanOrEqual(w[1]!);
  await page.setViewportSize({ width: 1366, height: 768 }); await page.getByLabel('Code from your authenticator app').fill(await codeFor(who.email)); await page.keyboard.press('Enter');
  await expect(page.locator('.recovery-codes li')).toHaveCount(10); await look(page, 'recovery-codes', found); const codes = (await page.locator('.recovery-codes li').allInnerTexts()).map((c) => c.trim());
  await btn(page, 'I’ve saved them, continue').click(); await expect(page.getByText(`Signed in as ${who.name}`)).toBeAttached();
  // Another browser: the code step, the other choice and back, then a recovery code.
  const other = await browser.newContext({ baseURL: baseURL! }); const p = await other.newPage();
  await p.goto('/sign-in'); await submitPassword(p, who.email); await expect(p.getByLabel('Code from your authenticator app')).toBeFocused(); await look(p, 'code', found);
  await btn(p, 'Use a recovery code instead').click(); await expect(p.getByLabel('Recovery code')).toBeFocused(); await look(p, 'recovery', found);
  const fits = await p.getByLabel('Recovery code').evaluate((e, c) => { (e as HTMLInputElement).value = c; const r = [e.scrollWidth, e.clientWidth]; (e as HTMLInputElement).value = ''; return r; }, codes[0]!); expect(fits[0]!).toBeLessThanOrEqual(fits[1]!);
  await btn(p, 'Use the authenticator app instead').click(); await expect(p.getByLabel('Code from your authenticator app')).toBeFocused();
  await p.keyboard.type('000000'); await p.keyboard.press('Enter'); await expect(p.getByRole('alert').first()).toBeVisible(); await p.waitForTimeout(300); say('wrong code: cursor, says', [await at(p), await p.getByRole('alert').allInnerTexts()]);
  await btn(p, 'Use a recovery code instead').click(); await p.getByLabel('Recovery code').fill(codes[0]!); await p.keyboard.press('Enter'); await expect(p.getByText(`Signed in as ${who.name}`)).toBeAttached();
  // Signed out under an open page: the same steps in a dialog, which keeps its own cursor and look.
  await p.goto('/account/password'); await p.getByLabel('Current password').fill('typed before'); await other.clearCookies();
  await p.getByLabel('New password').fill(`a brand new long phrase ${Date.now()}`); await btn(p, 'Change password').click();
  const d = p.getByRole('dialog', { name: 'You’ve been signed out' }); await expect(d).toBeVisible(); await p.waitForTimeout(400);
  say('dialog: cursor at the start', await at(p)); expect(await d.evaluate((e) => e.contains(document.activeElement))).toBe(true); await look(p, 'dialog', found);
  await submitPassword(d, who.email); await expect(d.getByLabel('Code from your authenticator app')).toBeVisible(); await p.waitForTimeout(300);
  say('dialog: cursor on the code step', await at(p)); await look(p, 'dialog-code', found);
  await d.getByLabel('Code from your authenticator app').fill(await codeFor(who.email)); await d.getByRole('button', { name: 'Continue', exact: true }).click(); await expect(d).toHaveCount(0); await expect(p.getByLabel('Current password')).toHaveValue('typed before');
  await other.close(); say('layout', found); expect(found).toEqual([]);
});
test('889 forgotten password, and the invitation and reset links, good and bad', async ({ page, baseURL }) => {
  const found: string[] = [], who = await seedPerson('sales');
  await page.goto('/sign-in'); await page.getByRole('link', { name: 'Forgot your password?' }).click(); await expect(page).toHaveURL(/\/password-reset$/);
  await expect(page.getByLabel('Email address')).toBeFocused(); await look(page, 'reset', found);
  await page.keyboard.type(who.email); await page.keyboard.press('Enter'); await expect(page.getByRole('main').getByRole('status').filter({ hasText: 'a link is on its way' })).toBeVisible(); await page.waitForTimeout(300); say('reset asked: cursor', await at(page)); await look(page, 'reset-sent', found);
  for (const [url, words] of [['/invite', 'This invite link doesn’t work'], ['/password-reset/new', 'This reset link doesn’t work']] as const) {
    await page.goto(url); await expect(page.getByRole('alert').filter({ hasText: words })).toBeVisible(); await look(page, `bad${url.replaceAll('/', '-')}`, found);
  }
  await page.getByRole('link', { name: 'Ask for a new link.' }).click(); await expect(page).toHaveURL(/\/password-reset$/);
  for (const [url, table, role] of [['/password-reset/new', 'password_resets', 'sales'], ['/invite', 'invites', 'sales']] as const) {
    const p = await seedPerson(role); if (table === 'invites') await sql(`update radcore.users set status = 'invited', password_hash = null, password_set_at = null where id = $1`, [p.id]);
    const token = await link(table, p.id); await page.goto('about:blank'); await page.goto(`${url}#token=${token}`);
    const box = page.getByRole('textbox', { name: 'New password' }); await expect(box).toBeFocused(); expect(page.url()).not.toContain(token); await look(page, `good${url.replaceAll('/', '-')}`, found);
    expect(await page.getByRole('link', { name: 'Cancel' }).count() + await page.getByRole('button', { name: 'Cancel' }).count()).toBe(0);
    await page.keyboard.type('short'); await page.keyboard.press('Enter'); await page.waitForTimeout(400); say(`${url} short: cursor, says`, [await at(page), await page.locator('.auth-page').innerText()]); await look(page, `short${url.replaceAll('/', '-')}`, found);
    const fresh = `a fresh long phrase ${randomBytes(6).toString('hex')}`; await box.fill(fresh); await page.keyboard.press('Enter');
    await expect(page.getByRole('main').getByRole('status').filter({ hasText: 'Your password is set' })).toBeVisible(); await look(page, `done${url.replaceAll('/', '-')}`, found);
    await page.getByRole('main').getByRole('link', { name: 'Sign in' }).click(); await submitPassword(page, p.email, fresh); await expect(page.getByText(`Signed in as ${p.name}`)).toBeAttached(); await page.context().clearCookies();
  }
  say('layout', found); expect(found).toEqual([]); void apiSignIn; void baseURL;
});
