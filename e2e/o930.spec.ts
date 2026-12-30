// Test round only, never merged (RAD-277, #930): a form is shown only to someone who may save it. Made-up data.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { as, btn, call, main, narrow, sql, today } from './o3.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';
import { openYearFor } from './seed-stock.ts';
test.use({ actionTimeout: 15_000 });
test.describe.configure({ timeout: 300_000 });
const say = (what: string, v: unknown) => console.log(`O930 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const CARD = 'You can’t open this', WHY = /Your role can’t save this, so the form isn’t shown|You can’t record or change expenses/;
const FORMS: [string, string][] = [['/sales/quotes/new', 'sales:write'], ['/sales/orders/new', 'sales:write'], ['/sales/invoices/new', 'invoices:write'], ['/sales/bookings/new', 'bookings:write'], ['/crm/leads/new', 'leads:write'],
  ['/purchases/orders/new', 'purchasing:write'], ['/purchases/bills/new', 'bills:write'], ['/purchases/returns/new', 'supplier_returns:write'], ['/stock/adjustments/new', 'stock:count'], ['/stock/counts/new', 'stock:count'], ['/stock/transfers/new', 'stock:move'],
  ['/stock/job-work/new', 'job_work:write'], ['/stock/job-work/receipts/new', 'job_work:write'], ['/accounts/journal/new', 'journal:post'], ['/accounts/transfers/new', 'payments:write'], ['/accounts/expenses/new', 'expenses:write']];
const WRITES = [...new Set(FORMS.map(([, p]) => p))];
const EDITS: [string, string][] = [['sales/quotes', 'sales:write'], ['sales/orders', 'sales:write'], ['sales/invoices', 'invoices:write'], ['purchases/orders', 'purchasing:write'], ['purchases/bills', 'bills:write'], ['purchases/returns', 'supplier_returns:write'], ['stock/adjustments', 'stock:count'], ['stock/counts', 'stock:count']];
/** Everything the admin role holds, but of the forms' own rights only `writes`. */
async function like(key: string, writes: readonly string[]) {
  await seedRole(key, `T ${key}`, []);
  await sql("insert into radcore.role_grants (role, permission, scope) select $1, permission, scope from radcore.role_grants where role = 'admin' and (permission <> all($2::text[]) or permission = any($3::text[]))", [key, WRITES, writes]);
}
/** Every card or form that was on the page for a moment, from the first paint on. */
const watch = (p: Page) => p.addInitScript(() => { const w = window as unknown as { seen: string[] }; w.seen = [];
  const look = () => { const m = document.querySelector('#main'); if (m === null) return; const now = [...(/You can’t open this|can’t save this|can’t record or change/.test(m.textContent ?? '') ? ['card'] : []), ...(m.querySelector('form') !== null ? ['form'] : [])]; for (const x of now) if (!w.seen.includes(x)) w.seen.push(x); };
  new MutationObserver(look).observe(document, { childList: true, subtree: true, characterData: true }); });
/** The form; a job-work receipt first asks which challan it answers. */
const ready = (p: Page, path: string) => (path === '/stock/job-work/receipts/new' ? main(p).getByText('No challan has goods still out.') : main(p).locator('form').first());
const seen = (p: Page) => p.evaluate(() => (window as unknown as { seen: string[] }).seen);
const slow = (p: Page) => p.route(/\/api\//, async (r) => { await new Promise((d) => setTimeout(d, 400)); await r.continue().catch(() => undefined); });
const may = async (p: Page) => ((await (await p.request.get(`/api/me?input=${encodeURIComponent('{}')}`)).json()) as { permissions: string[] }).permissions;

test('930 who may read but not save: the card at once, never the form', async ({ page, baseURL }) => {
  await like('t_reader', []); await as(page, baseURL!, 't_reader'); await watch(page); await slow(page); const wrong: unknown[] = [];
  for (const [path] of FORMS) { await page.goto(path); await expect(main(page).getByRole('heading', { level: 1, name: CARD }), path).toBeVisible(); await expect(main(page).getByText(WHY), path).toBeVisible(); await page.waitForTimeout(900); const was = await seen(page); if (was.includes('form')) wrong.push([path, was]);
    await expect(main(page).getByRole('heading', { level: 1 }), path).toHaveCount(1); await expect(main(page).locator('form, input, select, textarea'), path).toHaveCount(0); }
  say('reader: form flashed on', wrong); expect(wrong).toEqual([]); await narrow(page);
  const home = main(page).getByRole('link').last(); say('the way home', await home.innerText()); await home.click(); await expect(page).toHaveURL((x) => x.pathname === '/');
  const dead: unknown[] = []; for (const path of [...new Set(FORMS.map(([x]) => x.replace(/\/new$/, '')))]) { await page.goto(path); await page.waitForTimeout(1300); const links = await main(page).locator('a[href*="/new"]').evaluateAll((es) => es.map((e) => `${e.textContent ?? ''} ${e.getAttribute('href') ?? ''}`)); if (links.length > 0) dead.push([path, links]); }
  say('reader: lists that still offer a new one', dead);
});

test.describe('930 edit pages', () => {
  test.use({ expectedStatuses: [404] });
  test('930 an edit address: the reader gets the card, on a real quote too', async ({ page, baseURL }) => {
    const u = randomUUID().slice(0, 6).toUpperCase(), api = await apiSignIn(baseURL!, (await seedPerson('admin')).email); await openYearFor(today);
    const { id: categoryId } = await call<{ id: string }>(api, 'post', '/item-categories', { name: `T goods ${u}` });
    const { id: itemId } = await call<{ id: string }>(api, 'post', '/items', { sku: `T-${u}`, name: `T part ${u}`, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '100' });
    const { id: partyId } = await call<{ id: string }>(api, 'post', '/parties', { name: `T customer ${u}`, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
    const quote = await call<{ id: string }>(api, 'post', '/sales/quotes', { partyId, businessDate: today, validUntil: null, notes: null, lines: [{ itemId, qty: '1', rate: '100', discountPercent: '0' }] });
    const { id: supplierId } = await call<{ id: string }>(api, 'post', '/parties', { name: `T supplier ${u}`, kinds: ['supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
    const real: Record<string, string> = { 'sales/quotes': quote.id,
      'sales/orders': (await call<{ id: string }>(api, 'post', '/sales/orders', { partyId, businessDate: today, notes: null, lines: [{ itemId, qty: '1', rate: '100', discountPercent: '0' }] })).id,
      'purchases/orders': (await call<{ id: string }>(api, 'post', '/purchasing/orders', { supplierId, businessDate: today, expectedBy: null, notes: null, texts: [], lines: [{ itemId, qty: '2', rate: '30.00' }] })).id }; await api.dispose();
    await like('t_reader', []); await as(page, baseURL!, 't_reader'); await watch(page);
    for (const [at] of EDITS) { await page.goto(`/${at}/${real[at] ?? randomUUID()}/edit`); await page.waitForTimeout(1500); say(`reader edits ${at}`, [(await main(page).innerText()).replace(/\s+/g, ' ').slice(0, 160), await seen(page)]);
      await expect.soft(main(page).getByRole('heading', { level: 1, name: real[at] === undefined ? 'This could not be opened' : CARD }), at).toBeVisible(); await expect.soft(main(page).locator('form'), at).toHaveCount(0); }
    await page.goto(`/sales/quotes/${quote.id}`); await expect(main(page)).toContainText(`T part ${u}`); say('reader: buttons on the quote', await main(page).locator('button, a[href$="/edit"]').allInnerTexts());
    await like('t_reader', ['sales:write']); await page.goto(`/sales/quotes/${quote.id}/edit`); await expect(main(page).locator('form')).toHaveCount(1); await expect(main(page)).toContainText(/Save/); expect(await seen(page)).toEqual(['form']);
  });
});

test('930 the one right a form needs opens that form, with no card on the way', async ({ page, baseURL }) => {
  await like('t_writer', []); await as(page, baseURL!, 't_writer'); await watch(page); await slow(page); const wrong: unknown[] = [];
  for (const right of WRITES) { await like('t_writer', [right]);
    for (const [path, needs] of FORMS) { if (needs !== right) continue; await page.goto(path); await expect(main(page).getByRole('heading', { level: 1 }), path).not.toHaveText(CARD); await expect(ready(page, path), path).toBeVisible({ timeout: 20_000 }); const was = await seen(page); if (was.includes('card')) wrong.push([path, was]); }
    const other = FORMS.find(([, needs]) => needs !== right)!; await page.goto(other[0]); await expect(main(page).getByRole('heading', { level: 1, name: CARD }), `${right} alone, ${other[0]}`).toBeVisible(); }
  expect(wrong).toEqual([]);
});

test('930 admin and owner: each form as their rights say, by address and by the button on the list', async ({ page, baseURL }) => {
  for (const role of ['admin', 'owner']) { await page.context().clearCookies(); await as(page, baseURL!, role); await watch(page); await slow(page); const has = await may(page), got: unknown[] = [];
    for (const [path, needs] of FORMS) { const ok = has.includes(needs) && (needs !== 'expenses:write' || has.includes('expenses:read')); await page.goto(path); if (ok) await expect(ready(page, path), `${role} ${path}`).toBeVisible({ timeout: 20_000 }); else await expect(main(page).getByRole('heading', { level: 1, name: CARD }), `${role} ${path}`).toBeVisible();
      await page.waitForTimeout(500); const was = await seen(page); got.push([path, ok]); expect.soft(was, `${role} ${path}: only one of the two was ever shown`).toEqual(!ok ? ['card'] : path === '/stock/job-work/receipts/new' ? [] : ['form']); }
    say(`${role}: forms not theirs`, got.filter((g) => (g as [string, boolean])[1] === false));
    if (role === 'admin') { await page.goto('/sales/quotes'); await main(page).locator('a[href="/sales/quotes/new"]').first().click(); await expect(page).toHaveURL(/quotes\/new/); await expect(main(page).locator('form').first()).toBeVisible(); expect(await seen(page), 'by the button on the list').not.toContain('card'); }
    await page.unrouteAll({ behavior: 'ignoreErrors' }); }
});

test('930 Quick bill is in the menu only with all it needs', async ({ page, baseURL }) => {
  await as(page, baseURL!, 'admin'); await page.context().clearCookies(); await seedRole('t_bill', 'T bill', ['session:read']); await as(page, baseURL!, 't_bill');
  for (const [name, grants, there] of [['invoices only', ['invoices:write'], false], ['without deliveries', ['invoices:write', 'sales:write'], false], ['all three', ['invoices:write', 'sales:write', 'deliveries:write'], true]] as const) {
    await seedRole('t_bill', 'T bill', ['session:read', ...grants]); await page.goto('/'); await page.waitForTimeout(800); const open = btn(page, 'Menu'); if (await open.count() > 0 && await open.first().isVisible()) await open.first().click(); await page.waitForTimeout(500);
    const n = await page.locator('a[href="/sales/quick-bill"]').count(); say(`quick bill, ${name}`, n); expect(n > 0, name).toBe(there); }
});

test.describe('930 admin pages', () => {
  test.use({ expectedStatuses: [403, 503] });
  test('930 the permission matrix and WhatsApp in plain words', async ({ page, baseURL }) => {
    await seedRole('t_plain', 'T plain', ['session:read']); await as(page, baseURL!, 't_plain'); await page.goto('/admin/permissions'); await expect(main(page).getByRole('heading', { level: 1, name: CARD })).toBeVisible({ timeout: 20_000 }); await expect(main(page).getByText('Loading…')).toHaveCount(0); await expect(btn(page, 'Try again')).toHaveCount(0); await expectAccessible(page);
    await page.context().clearCookies(); await as(page, baseURL!, 'admin'); let down = true;
    await page.route(/\/api\/.*permission/, (r) => (down ? r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"unavailable","message":"E2E down","requestId":"e2e"}}' }) : r.continue()));
    await page.goto('/admin/permissions'); await page.waitForTimeout(9000); say('matrix, server down', (await main(page).innerText()).replace(/\s+/g, ' ').slice(0, 220)); if (await btn(page, 'Try again').count() > 0) { down = false; await btn(page, 'Try again').first().click(); await expect(main(page).getByRole('table').first()).toBeVisible({ timeout: 20_000 }); } else say('matrix: no Try again', true);
    // Nothing leaves the browser: every change is cut before it is sent.
    await page.route(/\/api\//, (r) => (r.request().method() === 'GET' ? r.fallback() : r.abort('aborted'))); await page.goto('/admin/whatsapp'); await main(page).getByRole('button', { name: 'Ask WhatsApp for approvals' }).first().click();
    await expect(main(page).getByRole('alert').filter({ hasText: /./ }).first()).toBeVisible({ timeout: 20_000 }); const words = await main(page).getByRole('alert').allInnerTexts(); say('WhatsApp, connection cut', words); expect(words.join(' ')).toContain('RadCore could not be reached'); expect(words.join(' ')).not.toMatch(/failed to fetch|NetworkError|Load failed/i);
  });
});
