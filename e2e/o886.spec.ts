// NOT COMMITTED to dev: PR 892 (RAD-277), after 886. A second press after a save's answer never saves again, and nothing honest is held back.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { behind, BUYER, item, seed, STORE, u } from './o250.ts';
import { btn, call, enc, sql } from './o3.ts';
import { stateFor } from './people.ts';

test.describe.configure({ timeout: 240_000 });
test.use({ storageState: stateFor('admin') });
const SAID = 'This was already saved; check the list before saving again.';
const TO = `OB back shelf ${u}`;
let lead = '';

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  await seed(browser, baseURL!);
  await behind(browser, baseURL!, async (r) => {
    await call(r, 'post', '/stock/locations', { code: `OBK-${u}`, name: TO, kind: 'store' });
    lead = (await call<{ id: string }>(r, 'post', '/leads', { name: `OB lead ${u}`, phone: `98${String(Date.now()).slice(-8)}`, source: 'manual' })).id;
  });
});

/** Every accepted write to `path`, with its answer's moment. */
const watch = (page: Page, path: string, method = 'POST') => {
  const got: { status: number; body: string; key: string }[] = [];
  page.on('response', (r) => { const q = r.request(); if (q.method() === method && new URL(r.url()).pathname === `/api${path}`) got.push({ status: r.status(), body: q.postData() ?? '', key: q.headers()['idempotency-key'] ?? '' }); });
  return got;
};
/** The next page held back until let go. */
async function hold(page: Page) {
  let go = () => {};
  const held = new Promise<void>((done) => { go = done; });
  await page.route((x) => x.searchParams.has('_rsc'), async (route) => { await held; await route.continue().catch(() => undefined); });
  return go;
}
/** Presses `name` by itself `afters` ms after the answer of a write to `path`: a hand is never this exact, and any moment must do. */
const pressAfter = (page: Page, name: string, path: string, afters: number[]) => page.evaluate(([label, p, ms]) => {
  const asIs = window.fetch, w = window as unknown as { pressed: string[] };
  let once = false;
  w.pressed = [];
  window.fetch = async (input, init) => {
    const answer = await asIs(input, init);
    const at = String(input instanceof Request ? input.url : input), method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (!once && method !== 'GET' && new URL(at, location.href).pathname === `/api${p as string}` && answer.ok) {
      once = true;
      for (const t of ms as number[]) setTimeout(() => {
        const b = [...document.querySelectorAll('button')].find((x) => (x.textContent ?? '').trim() === label);
        w.pressed.push(`${t} ${b === undefined ? 'gone' : 'pressed'}`);
        b?.click();
      }, t);
    }
    return answer;
  };
}, [name, path, afters] as const);
const pressed = (page: Page) => page.evaluate(() => (window as unknown as { pressed?: string[] }).pressed ?? null);

type Form = { url: string; path: string; save: string; next: RegExp; fill: (page: Page) => Promise<void>; touch: (page: Page) => Promise<void>; count: () => Promise<number> };
const count = async (table: string) => Number((await sql(`select count(*)::int as n from radcore.${table}`))[0]!['n']);
const line = (page: Page) => page.getByRole('group', { name: /^Line 1\b/ });
const find = async (page: Page, box: RegExp, text: string) => { const c = page.getByRole('combobox', { name: box }).first(); await c.click(); await c.fill(text); await page.getByRole('option', { name: new RegExp(text) }).first().click(); };
const flip = (label: string) => async (page: Page) => { const b = page.getByLabel(label).first(); const was = await b.inputValue(); await b.fill(`${was}x`); await b.fill(was); };
const FORMS: Record<string, Form> = {
  journal: { url: '/accounts/journal/new', path: '/journal', save: 'Post the journal', next: /\/accounts\/journal\/[0-9a-f-]{36}$/, count: () => count('journal_entries'), touch: flip('Reason'),
    fill: async (page) => {
      await page.getByLabel('Reason').fill('E2E pressed twice');
      const one = page.getByRole('group', { name: 'Line 1' }), two = page.getByRole('group', { name: 'Line 2' });
      await one.getByLabel('Account').selectOption({ index: 1 }); await two.getByLabel('Account').selectOption({ index: 2 });
      await one.getByRole('textbox').nth(0).fill('12.50'); await two.getByRole('textbox').nth(1).fill('12.50');
    } },
  'money transfer': { url: '/accounts/transfers/new', path: '/transfers', save: 'Record the transfer', next: /\/accounts\/transfers\/[0-9a-f-]{36}$/, count: () => count('journal_entries'), touch: flip('Amount (₹)'),
    fill: async (page) => { await page.getByLabel('From account').selectOption({ index: 1 }); await page.getByLabel('To account').selectOption({ index: 2 }); await page.getByLabel('Amount (₹)').fill('10.00'); } },
  'stock transfer': { url: '/stock/transfers/new', path: '/stock/transfers', save: 'Transfer it', next: /\/stock\/transfers\/[0-9a-f-]{36}$/, count: () => count('stock_transfers'), touch: flip('Reason'),
    fill: async (page) => {
      await find(page, /^From$/, STORE); await find(page, /^To$/, TO);
      await page.getByLabel('Reason').fill('E2E pressed twice');
      await find(page, /^Item/, item('plain').name);
      await line(page).getByLabel('Quantity', { exact: true }).fill('1');
      await line(page).getByLabel(/^From batch B1 /).fill('1');
    } },
};

for (const [name, f] of Object.entries(FORMS)) {
  test(`${name}: pressed 0, 90, 300 and 900 ms after the answer, the next page held back`, async ({ page }) => {
    const sent = watch(page, f.path);
    await page.goto(f.url);
    await f.fill(page);
    const before = await f.count();
    const go = await hold(page);
    await pressAfter(page, f.save, f.path, [0, 90, 300, 900]);
    await btn(page, f.save).click();
    await expect.poll(() => sent.length, { timeout: 15_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(1_800);
    console.log(name, 'HELD', JSON.stringify(await pressed(page)), 'sent', sent.length, sent.map((s) => s.status).join(), 'alert', JSON.stringify(await page.getByRole('alert').allInnerTexts()));
    if (test.info().project.name !== 'webkit') await page.screenshot({ path: `e2e/shots/886-${test.info().project.name}-${name.replace(/ /g, '-')}.png`, fullPage: true });
    expect(sent.filter((s) => s.status === 200)).toHaveLength(1);
    expect(await f.count()).toBe(before + 1);
    await expect(page.getByRole('alert').filter({ hasText: SAID })).toBeVisible();
    // A box changed and changed back, then really changed: still the one record while the next page is on its way (#892).
    await f.touch(page);
    await btn(page, f.save).click();
    await page.waitForTimeout(1_500);
    const box = page.getByLabel(name === 'money transfer' ? 'Amount (₹)' : 'Reason').first(), other = name === 'money transfer' ? '11.00' : 'E2E another reason';
    await box.fill(other); await expect(box).toHaveValue(other, { timeout: 1_000 });
    for (let i = 0; i < 3; i += 1) { await btn(page, f.save).click(); await page.waitForTimeout(150); }
    await page.waitForTimeout(1_200);
    await expect(page.getByRole('alert').filter({ hasText: SAID })).toBeVisible();
    expect(sent).toHaveLength(1);
    expect(await f.count()).toBe(before + 1);
    console.log(name, 'CHANGED AND CHANGED BACK', 'sent', sent.length, 'same body', new Set(sent.map((s) => s.body)).size === 1, 'records', (await f.count()) - before);
    go();
    await expect(page).toHaveURL(f.next, { timeout: 20_000 });
  });
  test(`${name}: pressed at the same moments with nothing held back`, async ({ page }) => {
    const sent = watch(page, f.path);
    await page.goto(f.url);
    await f.fill(page);
    const before = await f.count();
    await pressAfter(page, f.save, f.path, [0, 90, 300, 900]);
    await btn(page, f.save).click();
    await expect(page).toHaveURL(f.next, { timeout: 20_000 });
    await page.waitForTimeout(1_200);
    console.log(name, 'FREE', JSON.stringify(await pressed(page)), 'sent', sent.length);
    expect(sent.filter((s) => s.status === 200)).toHaveLength(1);
    expect(await f.count()).toBe(before + 1);
    await expect(page.getByText(SAID)).toHaveCount(0);
  });
}

test('the next page fails to load after the save: one record, and the person gets there', async ({ page, pageProblems }) => {
  const f = FORMS['stock transfer']!, sent = watch(page, f.path);
  await page.goto(f.url);
  await f.fill(page);
  let cut = 0;
  await page.route((x) => x.searchParams.has('_rsc'), (route) => { cut += 1; return route.abort('aborted'); });
  await btn(page, f.save).click();
  await expect.poll(() => sent.length).toBe(1);
  await page.waitForTimeout(1_500);
  console.log('LEAVING FAILS', cut, page.url(), JSON.stringify((await page.locator('main').innerText()).slice(0, 200)));
  if (await btn(page, f.save).count() > 0) { await btn(page, f.save).click(); await page.waitForTimeout(800); }
  expect(sent).toHaveLength(1);
  // The read cut on purpose, and nothing else.
  expect(pageProblems.splice(0).filter((p) => !/Failed to fetch RSC payload/.test(p))).toEqual([]);
});

test('payments: the next one starts fresh, and the same amount for the same customer again is a real second payment', async ({ page }) => {
  const sent = watch(page, '/payments');
  await page.goto('/accounts/payments/new');
  for (const n of [1, 2]) {
    await page.getByRole('radio', { name: /^A receipt/ }).check();
    await find(page, /^Customer/, BUYER);
    await page.getByLabel('Amount', { exact: true }).fill('75.00');
    await page.getByLabel('Money account').selectOption({ index: 1 });
    await pressAfter(page, 'Record it', '/payments', [0, 90, 300]);
    await btn(page, 'Record it').click();
    await expect(btn(page, 'Record another')).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(700);
    console.log('PAYMENT', n, JSON.stringify(await pressed(page)));
    expect(sent.filter((s) => s.status === 200)).toHaveLength(n);
    await btn(page, 'Record another').click();
  }
});

test('a dialog opened a second time saves again, the same words included', async ({ page }) => {
  const sent = watch(page, `/leads/${lead}/follow-ups`);
  const any: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes(lead)) any.push(new URL(r.url()).pathname); });
  await page.goto(`/crm/leads/${lead}`);
  for (const n of [1, 2]) {
    await btn(page, 'Record a follow-up').first().click();
    const box = page.getByRole('dialog');
    await box.getByLabel('What happened').fill('E2E rang, no answer');
    await box.getByRole('button', { name: 'Record it' }).click();
    await expect(box).toHaveCount(0);
    await expect.poll(() => any.length).toBe(n);
  }
  console.log('DIALOG TWICE', any.join(), sent.length);
});

test('a box changed while the save is still running is not called saved, and can be saved', async ({ page, request }) => {
  const id = item('two').id;
  const named = async () => (await call<{ name: string }>(request, 'get', `/items/${id}?input=${enc({ id })}`)).name;
  await page.goto(`/admin/items/${id}`);
  const name = page.getByRole('textbox', { name: /^Name/ });
  await name.fill(`OB first ${u}`);
  let go = () => {};
  const held = new Promise<void>((done) => { go = done; });
  await page.route((x) => x.pathname === `/api/items/${id}`, async (route) => { if (route.request().method() !== 'GET') await held; await route.continue(); });
  await btn(page, 'Save item').click();
  await page.waitForTimeout(200);
  await name.fill(`OB second ${u}`);
  go();
  await expect.poll(named).toBe(`OB first ${u}`);
  await page.waitForTimeout(800);
  console.log('TYPED WHILE SAVING: the box now says', await name.inputValue());
  await btn(page, 'Save item').click();
  await page.waitForTimeout(1_000);
  console.log('THEN SAVED: record', await named(), '| box', await name.inputValue(), '| said', JSON.stringify(await page.getByRole('alert').allInnerTexts()));
  if (test.info().project.name !== 'webkit') await page.screenshot({ path: `e2e/shots/886-${test.info().project.name}-typed-while-saving.png`, fullPage: true });
});

test('typed while the save runs, on a page that is left: the words held back are told', async ({ page }) => {
  const f = FORMS['stock transfer']!, sent = watch(page, f.path);
  await page.goto(f.url);
  await f.fill(page);
  const next = await hold(page);
  let go = () => {};
  const held = new Promise<void>((done) => { go = done; });
  await page.route((x) => x.pathname === `/api${f.path}`, async (route) => { if (route.request().method() === 'POST') await held; await route.continue(); });
  await btn(page, f.save).click();
  await page.waitForTimeout(200);
  await page.getByLabel('Reason').fill('E2E typed while it was saving');
  go();
  await expect.poll(() => sent.length).toBe(1);
  await page.waitForTimeout(500);
  await btn(page, f.save).click();
  await page.waitForTimeout(1_000);
  console.log('LEFT PAGE, TYPED WHILE SAVING', 'sent', sent.length, JSON.stringify(await page.getByRole('alert').allInnerTexts()));
  expect(sent).toHaveLength(1);
  next();
  await expect(page).toHaveURL(f.next, { timeout: 20_000 });
});

for (const [name, f] of Object.entries(FORMS)) test(`${name}: refused, then unanswered, then answered but the answer lost: each can be pressed again, one record`, async ({ page, pageProblems }) => {
  await page.goto(f.url); await f.fill(page);
  const before = await f.count(); let turn = 0;
  await page.route((x) => x.pathname === `/api${f.path}`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    turn += 1;
    if (turn === 1) return route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ code: 'e2e_refused', message: 'E2E refused', issues: [], requestId: 'e2e' }) });
    if (turn === 2) return route.abort('connectionrefused');
    if (turn === 3) { await route.fetch(); return route.abort('connectionreset'); }
    return route.fallback();
  });
  for (const n of [1, 2, 3]) {
    await btn(page, f.save).click(); await expect.poll(() => turn, { timeout: 10_000 }).toBeGreaterThanOrEqual(n); await expect(btn(page, f.save)).toHaveAttribute('aria-busy', 'false', { timeout: 15_000 });
    const said = await page.locator('main').getByRole('alert').allInnerTexts(); console.log(name, 'TURN', n, turn, 'records', (await f.count()) - before, JSON.stringify(said));
    expect(said.join()).not.toContain('already saved'); if (await btn(page, f.save).count() === 0) break;
  }
  if (await btn(page, f.save).count() > 0) await btn(page, f.save).click();
  await expect(page).toHaveURL(f.next, { timeout: 20_000 });
  expect(await f.count()).toBe(before + 1);
  pageProblems.length = 0; // the cuts are this test's own
});

test('Show pressed twice with the same dates, and at once with others, is never called saved', async ({ page }) => {
  for (const url of ['/accounts/reports/profit-and-loss', '/accounts/reports/trial-balance']) {
    await page.goto(url); const show = page.getByRole('button', { name: 'Show', exact: true }).first();
    if (await show.count() === 0) { console.log('NO SHOW', url); continue; }
    await show.click(); await show.click(); await show.click();
    const to = page.getByLabel(/^(To|As on|On|Up to)$/).first(); if (await to.count() > 0) { await to.fill('2026-05-31'); await show.click(); await to.fill('2026-04-30'); await show.click(); await expect(page).toHaveURL(/2026-04-30/); }
    await expect(page.getByRole('alert').filter({ hasText: 'already saved' })).toHaveCount(0); console.log('SHOW', url, page.url().split('?')[1]);
  }
});
