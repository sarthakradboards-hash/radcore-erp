// Test round only, never merged (RAD-277, #1033): a save that answers after the person has left. Made-up data; this round's own database.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { as, call, showTheme, sql } from './o3.ts';
test.use({ actionTimeout: 15_000, expectedStatuses: [409, 422] });
test.describe.configure({ timeout: 180_000 });
const who = () => test.info().project.name, say = (w: string, v: unknown) => console.log(`O1033 ${who()} ${w} => ${JSON.stringify(v)}`);
const toast = (p: Page) => p.locator('.kit-toast'), bar = (p: Page) => p.locator('.kit-saved-link'), link = (p: Page) => p.getByRole('link', { name: 'Saved — open it' });
const phone = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const box = (p: Page) => p.locator('#main form input[name="phone"]'), save = (p: Page) => p.locator('#main form button[type="submit"]').last();
const calm = async (p: Page) => { await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined); };
const start = async (p: Page) => { await p.locator('#main a[href="/crm/leads/new"]').first().click(); await expect(box(p)).toBeVisible(); await calm(p); };
/** Holds the next write until `go`; `how` answers it by hand. */
async function hold(p: Page, how?: (r: import('@playwright/test').Route) => Promise<void>) {
  let go = () => {}; const held = new Promise<void>((d) => { go = d; }); const sent = { n: 0 };
  await p.route('**/api/**', async (r) => { if (r.request().method() !== 'POST') return r.fallback(); sent.n += 1; await held; return how === undefined ? r.continue() : how(r); });
  return { go, sent };
}
/** A lead saved slowly, left by Back, and a new form begun. */
async function late(p: Page, how?: (r: import('@playwright/test').Route) => Promise<void>) {
  await p.goto('/crm/leads'); await calm(p); await start(p); const first = phone(); await box(p).fill(first); const h = await hold(p, how); await save(p).click(); await expect.poll(() => h.sent.n).toBe(1);
  p.on('dialog', (d) => void d.accept()); await p.evaluate(() => history.back()); await expect(p).toHaveURL(/\/crm\/leads$/); await start(p); p.removeAllListeners('dialog'); await box(p).pressSequentially('98'); return { ...h, first };
}
const over = (p: Page) => p.evaluate(() => { const t = document.querySelector('.kit-saved-link')!.getBoundingClientRect(), a = document.querySelector('.kit-saved-link a')?.getBoundingClientRect(); const on = [...document.querySelectorAll<HTMLElement>('.shell-header, #main button, #main input, #main a, .kit-form-foot, .kit-save-bar')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left < t.right - 1 && t.left + 1 < r.right && r.top < t.bottom - 1 && t.top + 1 < r.bottom; }).map((e) => `${e.tagName} ${(e.textContent || e.getAttribute('name') || e.className).slice(0, 30)}`); const hit = a === undefined ? null : document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2)?.textContent; return { toast: [t.left, t.top, t.right, t.bottom].map(Math.round), link: a === undefined ? null : [Math.round(a.width), Math.round(a.height)], inside: t.left >= 0 && t.right <= innerWidth && t.bottom <= innerHeight, over: on, hit, sideways: document.documentElement.scrollWidth - innerWidth }; });

for (const w of [320, 390, 1366]) test(`1033 left with Back, answer comes over a new form, at ${w}`, async ({ page, baseURL }) => {
  await page.setViewportSize({ width: w, height: w < 700 ? 700 : 768 }); await as(page, baseURL!, 'admin'); const s = await late(page); const y0 = (await save(page).boundingBox())!.y; s.go(); await expect(link(page)).toBeVisible(); say(`${w} Save moved by px when the message came`, Math.round((await save(page).boundingBox())!.y - y0)); await page.keyboard.type('7');
  await expect(page).toHaveURL(/\/crm\/leads\/new$/); await expect(box(page)).toHaveValue('987'); await expect(box(page)).toBeFocused(); expect(s.sent.n).toBe(1);
  const id = String((await sql('select id from radcore.leads order by created_at desc limit 1'))[0]!['id']); await expect(link(page)).toHaveAttribute('href', `/crm/leads/${id}`); expect.soft(await link(page).evaluate((e) => e.closest('[role="status"]') !== null), 'announced').toBe(true);
  const o = await over(page); say(`${w} toast`, { text: (await bar(page).innerText()).replace(/\s+/g, ' '), ...o }); expect.soft(o.inside).toBe(true); expect.soft(o.hit).toBe('Saved — open it'); expect.soft(o.sideways).toBeLessThanOrEqual(0);
  await expectAccessible(page); if (who() !== 'webkit') await page.screenshot({ path: `e2e/shots/1033-${w}-${who()}.png` });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(200); const end = await over(page); say(`${w} toast, page at its end`, { over: end.over, toast: end.toast }); expect.soft(o.over, 'covers at the top').toEqual([]); expect.soft(end.over, 'covers at the end').toEqual([]); await page.evaluate(() => window.scrollTo(0, 0));
  // Asked, and staying: the typing is kept. Is the link still there to press later?
  let asked = 0; page.once('dialog', (d) => { asked += 1; void d.dismiss(); }); await link(page).click(); await page.waitForTimeout(400); say(`${w} the link with typing in the form`, { asked, stillThere: await link(page).count(), url: new URL(page.url()).pathname }); await expect(box(page)).toHaveValue('987'); await expect.soft(link(page), 'stay keeps the link').toBeVisible();
});
test('1033 the link opens the record, by press and by keyboard, closes, stays without a timer, and goes once seen and left', async ({ page, baseURL }) => {
  await as(page, baseURL!, 'admin'); const s = await late(page); await box(page).fill(''); s.go(); await expect(link(page)).toBeVisible(); let n = 0; for (; n < 90; n += 1) { if (await link(page).evaluate((e) => e === document.activeElement)) break; await page.keyboard.press('Tab'); } say('Tab presses to the link from the first box', n); let back = 0; if (n >= 90) { await box(page).focus(); for (; back < 40; back += 1) { if (await link(page).evaluate((e) => e === document.activeElement)) break; await page.keyboard.press('Shift+Tab'); } say('Shift and Tab presses to the link', back); }
  if (n < 90 || back < 40) await page.keyboard.press('Enter'); else await link(page).click(); await expect(page).toHaveURL(/\/crm\/leads\/[0-9a-f-]{36}$/); await expect(page.locator('#main')).toContainText(s.first.slice(-4)); await expect(link(page)).toHaveCount(0); await page.unrouteAll({ behavior: 'ignoreErrors' });
  const again = await late(page); again.go(); await expect(link(page)).toBeVisible(); await page.waitForTimeout(17_000); await expect(link(page), 'no timer').toBeVisible(); await expect(box(page)).toHaveValue('98');
  const close = bar(page).getByRole('button'); say('close button', await close.innerText()); await close.focus(); await page.keyboard.press('Enter'); await expect(bar(page)).toHaveCount(0); say('cursor after closing by keyboard', await page.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.id ?? ''}`)); expect.soft(await page.evaluate(() => document.activeElement?.tagName), 'the cursor after Close').toBe('MAIN'); await expect(box(page)).toHaveValue('98'); await page.unrouteAll({ behavior: 'ignoreErrors' });
  page.once('dialog', (d) => void d.accept()); await page.goto('about:blank'); page.removeAllListeners('dialog'); const third = await late(page); third.go(); await expect(link(page)).toBeVisible(); await page.waitForTimeout(500); page.once('dialog', (d) => void d.accept()); await page.evaluate(() => history.back()); await expect(page).toHaveURL(/\/crm\/leads$/); await expect(link(page), 'seen, then left').toHaveCount(0);
});
test('1033 the message in light and dark reads and is axe clean', async ({ page, baseURL }) => {
  await as(page, baseURL!, 'admin'); const s = await late(page); s.go(); await expect(link(page)).toBeVisible(); for (const theme of ['light', 'dark'] as const) { await showTheme(page, theme); say(`${theme} link`, await link(page).evaluate((e) => [getComputedStyle(e).color, getComputedStyle(e.closest('.kit-saved-link')!).backgroundColor, getComputedStyle(e).textDecorationLine])); await expectAccessible(page); }
  await expect(link(page), 'still shown while axe looked').toBeVisible();
});
test('1033 a save refused after leaving, and one nobody left', async ({ page, baseURL }) => {
  await as(page, baseURL!, 'admin'); const s = await late(page, (r) => r.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ error: { code: 'validation_failed', message: 'Made refusal', issues: [] } }) })); s.go(); await page.waitForTimeout(1500); say('refused late: said', (await toast(page).innerText()).trim()); await expect(page).toHaveURL(/\/crm\/leads\/new$/); await expect(box(page)).toHaveValue('98'); await page.unrouteAll({ behavior: 'ignoreErrors' });
  // Same tab, after all that leaving: a save the person waits for still takes them to the record.
  await box(page).fill(phone()); await save(page).click(); await expect(page).toHaveURL(/\/crm\/leads\/[0-9a-f-]{36}$/); await expect(link(page)).toHaveCount(0);
});
test('1033 a role made after leaving says so', async ({ page, baseURL }) => {
  await as(page, baseURL!, 'admin'); await page.goto('/admin/roles'); await calm(page); await page.locator('#main a[href^="/admin/roles/"]').first().click(); await expect(page).toHaveURL(/\/admin\/roles\/.+/); await page.evaluate(() => history.back()); await expect(page).toHaveURL(/\/admin\/roles$/); await calm(page);
  const name = `Late role ${randomUUID().slice(0, 5)}`; await page.getByRole('button', { name: 'New role' }).first().click(); const d = page.getByRole('dialog'); await d.getByLabel('Name').fill(name); await d.getByLabel('What it’s for').fill('Made late'); await d.getByLabel('Reason').fill('E2E'); const h = await hold(page); await d.locator('button[type="submit"]').click(); await expect.poll(() => h.sent.n).toBe(1);
  page.on('dialog', (x) => void x.accept()); await page.evaluate(() => history.forward()); await expect(page).toHaveURL(/\/admin\/roles\/.+/); const at = page.url(); h.go(); await expect.poll(async () => (await sql('select 1 from radcore.roles where name = $1', [name])).length).toBe(1); const heard: string[] = []; for (let i = 0; i < 12; i += 1) { const x = (await toast(page).innerText()).trim(); if (x !== '' && heard.at(-1) !== x) heard.push(x); await page.waitForTimeout(150); } say('late role: said', heard); expect(page.url()).toBe(at);
});

// The message now stands in the page and pushes it down: what of a list that is open, and of someone further down the page?
test('1033 the message comes while a list is open, and while the page is scrolled', async ({ page, baseURL }) => {
  const { api } = await as(page, baseURL!, 'admin'); const lead = await call<{ id: string }>(api, 'post', '/leads', { phone: phone(), name: `Made lead ${randomUUID().slice(0, 5)}`, source: 'manual' });
  for (const [w, h] of [[1366, 768], [320, 640]] as const) for (const down of [false, true]) { await page.setViewportSize({ width: w, height: h });
    await page.goto(`/crm/leads/${lead.id}`); await calm(page); await page.goto('/crm/leads'); await calm(page); await start(page); await box(page).fill(phone()); const held = await hold(page); await save(page).click(); await expect.poll(() => held.sent.n).toBe(1); page.on('dialog', (d) => void d.accept()); await page.evaluate(() => history.back()); await expect(page).toHaveURL(/\/crm\/leads$/);
    await page.locator(`a[href="/crm/leads/${lead.id}"]`).filter({ visible: true }).first().click(); await expect(page).toHaveURL(new RegExp(`${lead.id}$`)); await page.locator('#main a[href$="/quote"]').filter({ visible: true }).first().click(); await expect(page).toHaveURL(/\/quote$/); await calm(page);
    const b = page.locator('[cmdk-input]').filter({ visible: true }).last(); await b.focus(); await b.pressSequentially('zz'); const pop = page.locator('.kit-picker-pop:visible, [cmdk-list]:visible').first(); await expect(pop).toBeVisible(); await page.waitForTimeout(500); if (down) { await b.evaluate((e) => e.scrollIntoView({ block: 'start', behavior: 'instant' })); await page.waitForTimeout(300); }
    const at = async () => { const [x, y] = [(await b.boundingBox())!, (await pop.boundingBox())!]; return { box: Math.round(x.y), list: Math.round(y.y), gap: Math.round(y.y > x.y ? y.y - x.y - x.height : x.y - y.y - y.height), scroll: await page.evaluate(() => Math.round(scrollY)) }; }; const before = await at(); held.go(); await expect(link(page)).toBeVisible(); await page.waitForTimeout(400); const after = await at(), t = (await bar(page).boundingBox())!; say(`${w} list open${down ? ', scrolled' : ''}`, { before, after, messageInSight: t.y + t.height > 0 && t.y < h, message: Math.round(t.y) }); if (before.scroll > 0) expect.soft(Math.abs(after.box - before.box), `${w}: the box typed in stays where it was`).toBeLessThanOrEqual(1); expect.soft(Math.abs(after.gap - before.gap), `${w}: the list went with its box`).toBeLessThanOrEqual(2); page.removeAllListeners('dialog'); await page.unrouteAll({ behavior: 'ignoreErrors' }); page.once('dialog', (d) => void d.accept()); await page.goto('about:blank'); page.removeAllListeners('dialog'); }
});
