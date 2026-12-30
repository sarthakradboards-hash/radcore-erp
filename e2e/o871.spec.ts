// Test round only, never merged (RAD-274, #871): To pay and Register payment. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { formatDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { as, btn, call, earlier, enc, focused, main, seedSales, sql, today } from './o3.ts';
import { apiSignIn, seedPerson, seedReadyFile, seedRole, stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 240_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
let api: APIRequestContext, category = '', account = '';
const say = (what: string, v: unknown) => console.log(`O871 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const shot = async (p: Page, name: string) => { if (test.info().project.name !== 'webkit') await p.screenshot({ path: `e2e/shots/871-${test.info().project.name}-${name}.png`, fullPage: true }); };
async function supplier(name: string, bills: [number, string][]) {
  const { id } = await call<{ id: string }>(api, 'post', '/parties', { name, kinds: ['supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
  const numbers: string[] = [];
  for (const [ago, amount] of bills) { const number = `T${String(numbers.length + 1)}-${randomUUID().slice(0, 6).toUpperCase()}`, date = day(ago); numbers.push(number);
    const e = await call<{ id: string }>(api, 'post', '/expenses', { businessDate: date, supplierId: id, supplierInvoiceNumber: number, supplierInvoiceDate: date, supplierGstin: null, payFromAccountId: null, statedTotal: amount, fileId: await seedReadyFile('expense_bill'), notes: null,
      lines: [{ categoryId: category, accountId: account, description: null, taxable: amount, gstRate: '0', cgst: '0', sgst: '0', igst: '0' }] });
    await call(api, 'post', `/expenses/${e.id}/post`, { id: e.id }); }
  return { id, name, numbers };
}
test.beforeAll(async ({ baseURL }) => {
  test.setTimeout(240_000); api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `T setup ${u}` })).email); await openYearFor(earlier); await openYearFor(today);
  const chart = await call<{ items: { id: string; type: string; controlKind: string }[] }>(api, 'get', `/accounts?input=${enc({})}`);
  account = (await call<{ id: string }>(api, 'post', '/accounts', { name: `T cost ${u}`, parentId: chart.items.find((a) => a.type === 'expense' && a.controlKind === 'none')!.id })).id;
  category = (await call<{ id: string }>(api, 'post', '/expense-categories', { name: `T category ${u}`, credit: 'blocked', blockedClause: '(b)(i)', accountIds: [account] })).id;
});
test.afterAll(async () => { await api?.dispose(); });
/** Payments recorded for the supplier, what of them reached a bill, and what each bill still has open. */
const money = async (id: string) => ({ ...(await sql(`select count(*)::int n, coalesce(sum(amount), 0)::text total from radcore.payments where party_id = $1 and kind = 'payment'`, [id]))[0]!,
  open: (await sql(`select open::text from radcore.v_open_bills where party_id = $1 and side = 'payable' order by due_date, bill_date`, [id])).map((r) => r['open']) });
const dialog = (p: Page) => p.getByRole('dialog', { name: 'Register payment' });
const amount = (p: Page) => dialog(p).getByLabel('Amount', { exact: true });
async function opened(p: Page, id: string) {
  if (!p.url().endsWith(id)) await p.goto(`/accounts/to-pay/${id}`); await btn(p, 'Register payment').click(); await expect(dialog(p)).toBeVisible();
  const from = dialog(p).getByLabel('Money account'); await expect(from.locator('option', { hasText: /bank/i }).first()).toBeAttached(); await from.selectOption({ label: (await from.locator('option', { hasText: /bank/i }).first().textContent())! });
}
const pay = (p: Page) => dialog(p).getByRole('button', { name: 'Register payment', exact: true });
const twice = (b: Locator) => b.evaluate((e: HTMLElement) => { e.click(); e.click(); setTimeout(() => e.click(), 60); });
const slow = async (p: Page) => { await p.route(/\/api\/payments(\/|$)/, async (r) => { if (r.request().method() === 'POST') await new Promise((d) => setTimeout(d, 900)); await r.continue(); }); };

test('871 part payment, limits, then the rest: pressed twice records one', async ({ page }) => {
  const s = await supplier(`T part ${u}`, [[3, '50'], [0, '100']]); await opened(page, s.id);
  await expect(dialog(page)).toContainText(`Starts with bill ${s.numbers[0]!}`); await expect(amount(page)).toHaveValue('50.00');
  for (const bad of ['0', '-5', 'abc', '']) { await amount(page).fill(bad); await pay(page).click(); await expect(dialog(page).getByText(/more than/i).first()).toBeVisible(); }
  const other = dialog(page).getByLabel(new RegExp(`^Pay ${s.numbers[1]!}`)); await amount(page).fill('200'); await other.fill('100.01'); await pay(page).click(); await expect(dialog(page).getByText('no more than what is open')).toBeVisible();
  await amount(page).fill('20'); await other.fill('30'); await pay(page).click(); await expect(dialog(page).getByText('The other bills add up to more than this amount')).toBeVisible();
  expect(await money(s.id)).toMatchObject({ n: 0, open: ['50.00', '100.00'] });
  await other.fill(''); await amount(page).fill('20.25'); await slow(page); await twice(pay(page)); await expect(dialog(page)).toHaveCount(0, { timeout: 20_000 }); await page.waitForTimeout(1500);
  expect(await money(s.id)).toEqual({ n: 1, total: '20.25', open: ['29.75', '100.00'] }); await expect(main(page).getByRole('row').filter({ hasText: s.numbers[0]! })).toContainText('₹29.75'); say('cursor after a part payment', await focused(page));
  await opened(page, s.id); await expect(amount(page)).toHaveValue('29.75'); await amount(page).press('Enter'); await amount(page).press('Enter').catch(() => {}); await expect(dialog(page)).toHaveCount(0, { timeout: 20_000 }); await page.waitForTimeout(1500);
  expect(await money(s.id)).toEqual({ n: 2, total: '50.00', open: ['100.00'] });
  // More than is owed: the bill takes what is open, the rest is shown as not on a bill.
  await opened(page, s.id); await amount(page).fill('130'); await pay(page).click(); await expect(dialog(page)).toHaveCount(0, { timeout: 20_000 }); await page.waitForTimeout(800);
  expect(await money(s.id)).toEqual({ n: 3, total: '180.00', open: [] }); await expect(btn(page, 'Register payment')).toHaveCount(0); await expect(main(page)).toContainText('No bill is open.'); say('overpaid page', (await main(page).innerText()).slice(0, 600)); await shot(page, 'overpaid');
  await page.goto('/accounts/to-pay'); say('overpaid on the list', await main(page).getByRole('row').filter({ hasText: s.name }).allInnerTexts());
});
test('871 two tabs: the second is told, and records nothing by itself', async ({ page, context }) => {
  const s = await supplier(`T tabs ${u}`, [[2, '80']]), two = await context.newPage(); await opened(page, s.id); await opened(two, s.id);
  await pay(page).click(); await expect(dialog(page)).toHaveCount(0, { timeout: 20_000 }); await expect.poll(async () => (await money(s.id)).open).toEqual([]);
  await pay(two).click(); await expect.soft(two.getByText(/There’s nothing left to pay here/).first(), 'the second tab is told').toBeAttached(); say('second tab: dialog, words', [await dialog(two).allInnerTexts(), await focused(two)]); await expect.soft(dialog(two).getByRole('textbox')).toHaveCount(0); for (const w of [1366, 320]) { await two.setViewportSize({ width: w, height: 768 }); await expectAccessible(two); expect.soft(await wrong(two), `nothing left, ${w}`).toEqual([]); await shot(two, `nothing-left-${w}`); } await two.setViewportSize({ width: 1366, height: 768 }); expect(await money(s.id)).toMatchObject({ n: 1, total: '80.00' });
  if (await dialog(two).count() > 0) await two.keyboard.press('Escape'); await expect(dialog(two)).toHaveCount(0); await two.waitForTimeout(600); say('second tab afterwards', [(await main(two).innerText()).slice(0, 400), await focused(two)]);
  // A tab left on old figures: the press itself finds nothing owed.
  const t = await supplier(`T stale ${u}`, [[1, '60']]); await two.goto(`/accounts/to-pay/${t.id}`); await expect(btn(two, 'Register payment')).toBeVisible(); await opened(page, t.id); await pay(page).click(); await expect(dialog(page)).toHaveCount(0, { timeout: 20_000 }); await expect.poll(async () => (await money(t.id)).open).toEqual([]);
  if (await btn(two, 'Register payment').count() > 0) await btn(two, 'Register payment').click(); await two.waitForTimeout(1200); await expect(dialog(two)).toHaveCount(0); expect(await money(t.id)).toMatchObject({ n: 1 });
  await two.close();
});
test.describe('871 lost answers', () => {
  test.use({ expectedStatuses: [500, 503] });
  test('871 the answer lost, then pressed again: one payment', async ({ page }) => {
    const s = await supplier(`T lost ${u}`, [[2, '90']]); await opened(page, s.id); let n = 0;
    await page.route(/\/api\/payments$/, async (r) => { if (r.request().method() !== 'POST') return r.continue(); n += 1; if (n === 1) { await r.fetch(); return r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"unavailable","message":"E2E lost","requestId":"e2e"}}' }); } return r.continue(); });
    await pay(page).click(); await expect(dialog(page).getByRole('alert').first()).toBeVisible(); say('lost: says', await dialog(page).getByRole('alert').allInnerTexts()); expect(await money(s.id)).toMatchObject({ n: 1, open: ['90.00'] });
    await pay(page).click(); await page.waitForTimeout(3000); const m = await money(s.id); say('lost, pressed again', { m, n, left: await page.getByRole('alert').allInnerTexts() }); expect(m).toMatchObject({ n: 1, total: '90.00' });
    // Applying it fails: the page names the payment and offers no second one.
    const t = await supplier(`T unapplied ${u}`, [[2, '40']]); await page.goto(`/accounts/to-pay/${t.id}`); await opened(page, t.id); await page.route(/\/api\/payments\/[^/]+\/allocations/, (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"unavailable","message":"E2E refused","requestId":"e2e"}}' }));
    await pay(page).click(); await expect(main(page).getByRole('alert').first()).toBeVisible({ timeout: 20_000 }); say('not applied: says', await main(page).getByRole('alert').allInnerTexts()); await expect(btn(page, 'Register payment')).toHaveCount(0); expect(await money(t.id)).toMatchObject({ n: 1 });
    await page.reload(); await page.waitForTimeout(1500); say('not applied, after a reload', await page.locator('.admin-notice').allInnerTexts()); await shot(page, 'unapplied-reloaded');
  });
});
test.describe('871 rights', () => {
  test.use({ storageState: { cookies: [], origins: [] }, expectedStatuses: [403] });
  test('871 who may see and pay', async ({ page, baseURL }) => {
    const s = await supplier(`T rights ${u}`, [[2, '1234.56']]), k = u.toLowerCase().replace(/[^a-z]/g, 'x'), base = ['session:read', 'reports:read'];
    for (const [key, grants] of [[`t_nocost_${k}`, [...base, 'payments:write', 'payments:read', 'money_accounts:read', 'expenses:read', 'parties:read']], [`t_readonly_${k}`, [...base, 'cost:read', 'expenses:read']], [`t_none_${k}`, ['session:read', 'payments:write', 'parties:read']]] as const) {
      await seedRole(key, key, grants); await page.context().clearCookies(); await as(page, baseURL!, key);
      for (const path of ['/accounts/to-pay', `/accounts/to-pay/${s.id}`]) { await page.goto(path); await page.waitForTimeout(1500); const text = (await main(page).innerText()).replace(/\s+/g, ' '); say(`${key} ${path.length > 20 ? 'supplier' : 'list'}`, text.slice(0, 700)); await shot(page, `${key.slice(0, 8)}-${path.length > 20 ? 'supplier' : 'list'}`);
        await expect(btn(page, 'Register payment')).toHaveCount(0); if (path.length > 20 && key.startsWith('t_nocost')) await expect(main(page).getByRole('row').filter({ hasText: s.numbers[0]! })).toContainText('Hidden'); if (key.startsWith('t_none')) expect(text).not.toContain('1,234.56'); if (key.startsWith('t_readonly') && path.length > 20) expect(text).toContain('1,234.56'); await expectAccessible(page); }
      say(`${key} menu`, await page.locator('header a[href="/accounts/to-pay"], nav:not([aria-label*=readcrumb]) a[href="/accounts/to-pay"]').evaluateAll((es) => es.map((e) => e.closest('nav')?.getAttribute('aria-label') ?? 'header')));
    }
  });
});
const wrong = (p: Page) => p.evaluate(() => {
  const out: string[] = [], over = document.documentElement.scrollWidth - document.documentElement.clientWidth; if (over > 0) out.push(`page scrolls sideways by ${over}`);
  const name = (e: Element) => `${e.tagName} "${(e.textContent ?? '').trim().slice(0, 40)}"`;
  for (const b of document.querySelectorAll('.kit-table-scroll')) if (b.scrollWidth > b.clientWidth + 1) out.push(`a table swipes sideways ${b.scrollWidth}/${b.clientWidth}`);
  const root = document.querySelector('[role=dialog]') ?? document.querySelector('#main')!, edge = root.getBoundingClientRect();
  const leaf = [...root.querySelectorAll<HTMLElement>('td, th, dd, dt, button, input, select, a, legend, label, .to-pay-line > span')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && e.closest('.visually-hidden') === null && getComputedStyle(e).clipPath === 'none' && (e.closest('thead') === null || getComputedStyle(e.closest('thead')!).clipPath === 'none') && getComputedStyle(e).visibility !== 'hidden'; });
  for (const e of leaf) { const g = document.createRange(); g.selectNodeContents(e); const q = g.getBoundingClientRect(), r = e.getBoundingClientRect(); if (r.right > edge.right + 1 || q.right > edge.right + 1) out.push(`${name(e)} goes past the edge`);
    if (e.matches('input:not([type=date]), select, button') && e.scrollWidth > e.clientWidth + 1) out.push(`${name(e)} ${(e as HTMLInputElement).value ?? ''} cut off ${e.scrollWidth}/${e.clientWidth}`);
    // A sum or a date is never broken over two lines.
    const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n !== null; n = w.nextNode()) for (const m of (n.textContent ?? '').matchAll(/₹[\d,.]+|\d\d-\d\d-\d{4}/g)) { g.setStart(n, m.index); g.setEnd(n, m.index + m[0].length); if (new Set([...g.getClientRects()].map((c) => Math.round(c.top))).size > 1) out.push(`${m[0]} is broken in ${name(e)}`); } }
  return [...new Set(out)];
});
test('871 the list, its groups and filter, a supplier and the dialog, at every width', async ({ page }) => {
  const found: string[] = [], big = await supplier(`T Bharat Precision Skateboard Components & Allied Trading Company ${u}`, [[9, '1234567.89'], [5, '99999.95'], [0, '12345.60']]), small = await supplier(`T small ${u}`, [[5, '10.05']]), fresh = await supplier(`T fresh ${u}`, [[0, '77.70']]);
  const look = async (name: string, open?: () => Promise<void>) => { for (const [w, h] of [[1366, 768], [1024, 768], [768, 1024], [360, 740], [320, 640]] as const) { await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(250); await open?.(); for (const x of await wrong(page)) found.push(`${name} ${w}: ${x}`); await shot(page, `${name}-${w}`); if (w === 1366 || w === 320) { await expectAccessible(page); await page.emulateMedia({ colorScheme: 'dark' }); await expectAccessible(page); await shot(page, `${name}-${w}-dark`); await page.emulateMedia({ colorScheme: 'light' }); } } await page.setViewportSize({ width: 1366, height: 768 }); };
  await page.goto('/accounts/to-pay'); const row = (n: string) => main(page).getByRole('row').filter({ hasText: n }); await expect(row(big.name)).toBeVisible(); await look('list');
  const order = await main(page).locator('tr[data-row]').allInnerTexts(); expect(order.findIndex((x) => x.includes(big.name))).toBeLessThan(order.findIndex((x) => x.includes(small.name)));
  // Grouped: every heading is seen and stands over its own rows, at a desk and on a phone; folding hides only its own.
  const group = page.getByLabel('Group by'); await group.selectOption({ label: 'Oldest due' }); const heads = main(page).locator('.kit-group th');
  const seen = async (w: number) => { const g = await heads.evaluateAll((es) => es.map((e) => { const r = e.getBoundingClientRect(), n = e.closest('tbody')!.querySelector('tr[data-row]')?.getBoundingClientRect(); return { text: (e.textContent ?? '').trim(), shown: r.width > 50 && r.height > 10 && getComputedStyle(e).display !== 'none', above: n === undefined || r.bottom <= n.top + 2 }; })); say(`headings ${w}`, g); for (const x of g) if (!x.shown || !x.above) found.push(`group ${w}: ${JSON.stringify(x)}`); expect(g.length).toBeGreaterThanOrEqual(3); };
  for (const w of [1366, 360, 320]) { await page.setViewportSize({ width: w, height: 740 }); await page.waitForTimeout(250); await seen(w); } await look('grouped');
  const fold = heads.filter({ hasText: formatDate(day(5)) }).getByRole('button'); await fold.click(); await expect(row(small.name)).toBeHidden(); await expect(row(big.name)).toBeVisible(); await fold.click(); await expect(row(small.name)).toBeVisible(); await group.selectOption({ label: 'Nothing' });
  // The filter, on a phone: folded away, says it is on, survives a reload and Back.
  await page.setViewportSize({ width: 360, height: 740 }); await btn(page, 'Filters').click(); await page.getByLabel('Show', { exact: true }).selectOption({ label: 'Overdue' }); await expect(row(fresh.name)).toHaveCount(0); await expect(row(small.name)).toBeVisible(); await expect(btn(page, 'Filters (on)')).toBeVisible(); await look('filter-on', async () => { if ((page.viewportSize()!.width) <= 768) { const b = btn(page, 'Filters (on)'); if (await b.getAttribute('aria-expanded') !== 'true') await b.click(); } });
  await page.setViewportSize({ width: 320, height: 640 }); await page.reload(); await expect(btn(page, 'Filters (on)')).toBeVisible(); await expect(row(small.name)).toBeVisible(); await expect(row(fresh.name)).toHaveCount(0); say('filtered address', page.url().replace(/^.*3\d+/, ''));
  await btn(page, 'Filters (on)').click(); await page.getByLabel('Show', { exact: true }).selectOption({ label: 'Due this week' }); await expect(row(fresh.name)).toBeVisible(); await expect(row(small.name)).toHaveCount(0); await page.getByLabel('Show', { exact: true }).selectOption({ label: 'All' }); await expect(row(small.name)).toBeVisible();
  // To the supplier by keyboard, the dialog, and Escape puts the cursor back.
  await page.setViewportSize({ width: 1366, height: 768 }); await main(page).getByRole('link', { name: big.name }).focus(); await page.keyboard.press('Enter'); await expect(page.getByRole('heading', { level: 1 })).toHaveText(big.name); await look('supplier');
  await btn(page, 'Register payment').focus(); await page.keyboard.press('Enter'); await expect(dialog(page)).toBeVisible(); await expect(amount(page)).toHaveValue('1234567.89'); await look('dialog');
  for (const [w, h] of [[1366, 768], [320, 640]] as const) { await page.setViewportSize({ width: w, height: h }); await pay(page).focus(); await page.waitForTimeout(200); const b = (await pay(page).boundingBox())!; if (b.y < 0 || b.y + b.height > h + 1) found.push(`dialog ${w}: its button is off screen ${JSON.stringify(b)}`); }
  await page.setViewportSize({ width: 1366, height: 768 }); await page.keyboard.press('Escape'); await expect(dialog(page)).toHaveCount(0); await page.waitForTimeout(300); say('cursor after Escape', await focused(page)); say('layout', found); expect(found).toEqual([]);
});
// auditor-web on cda57af7: after applying part of it, opening Apply again must show what is open now, also while the re-read is slow.
test.describe('871 apply', () => { test.use({ expectedStatuses: [409, 422] });
for (const side of ['payment', 'receipt'] as const) test(`871 apply part of a ${side}, open Apply again: the new open amount`, async ({ page, browser, baseURL }) => {
  let partyId = '', bill = '', open = 0;
  if (side === 'payment') { const s = await supplier(`T apply ${u}`, [[2, '500'], [0, '40']]); partyId = s.id; bill = s.numbers[0]!; open = 500; } else { const s = await seedSales(browser, baseURL!); partyId = s.dealerId; bill = s.overdue.number; open = 1050; }
  const bank = (await call<{ items: { id: string; name: string }[] }>(api, 'get', `/money-accounts?input=${enc({})}`)).items.find((a) => /bank/i.test(a.name))!.id;
  const { id } = await call<{ id: string }>(api, 'post', '/payments', { kind: side, partyId, amount: '300.00', accountId: bank, businessDate: today });
  const box = page.getByLabel(new RegExp(`^Apply to ${bill}`)), show = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`, labels = () => page.locator('label', { hasText: `Apply to ${bill}` }).allInnerTexts();
  await page.goto(`/accounts/payments/${id}`); const start = btn(page, 'Apply to bills'); await start.click(); await expect(box).toBeVisible(); expect((await labels()).join()).toContain(show(open));
  await page.route(/\/api\/(to-pay|parties|accounts|purchasing)[^?]*(\?|$)/, async (r) => { if (r.request().method() === 'GET') await new Promise((d) => setTimeout(d, 1200)); await r.continue(); });
  for (const [amt, left] of [['100', open - 100], ['50.50', open - 150.5]] as const) {
    await box.fill(amt); await btn(page, 'Apply it').click(); await expect(btn(page, 'Apply it')).toHaveCount(0, { timeout: 20_000 }); await start.click(); await expect(box).toBeVisible({ timeout: 20_000 });
    const at = (await labels()).join(); await page.waitForTimeout(2500); say(`${side} after ${amt}: at once, then settled`, [at, await labels()]); expect(at).toContain(show(left)); expect((await labels()).join()).toContain(show(left)); }
  // More than the bill or the money has left is refused, and nothing is applied.
  await box.fill('200'); await btn(page, 'Apply it').click(); await expect(page.getByRole('alert').filter({ hasText: /./ }).first()).toBeVisible(); say(`${side} too much`, await page.getByRole('alert').allInnerTexts());
  expect(Number((await sql('select open::text from radcore.v_open_bills where party_id = $1 order by due_date limit 1', [partyId]))[0]!['open'])).toBe(open - 150.5);
});
});
// Two tabs at the same moment: 'pressed' as they fall, 'held' with both payments let go together, after both have read what is owed.
test.describe('871 at once', () => { test.use({ expectedStatuses: [409, 422] });
for (const how of ['pressed', 'held'] as const) test(`871 same moment, two tabs, ${how}: the bill is never overpaid, and what is left over is told`, async ({ page, context }) => {
  const b = await supplier(`T same ${how} ${u}`, [[1, '70']]), two = await context.newPage(); await opened(page, b.id); await opened(two, b.id); const posts: string[] = [];
  let go = () => {}; const both = new Promise<void>((d) => { go = d; });
  await context.route(/\/api\/payments(\/[^/]+\/allocations)?$/, async (r) => { if (r.request().method() === 'POST') { posts.push(new URL(r.request().url()).pathname.replace(/[0-9a-f-]{36}/, ':id')); if (how === 'held' && posts.length <= 2) { if (posts.length === 2) go(); await Promise.race([both, new Promise((d) => setTimeout(d, 5000))]); } } await r.continue(); });
  await Promise.all([pay(page).click(), pay(two).click()]); await page.waitForTimeout(7000);
  const m = await money(b.id), on = await sql('select p.number, p.status, p.amount::text paid, coalesce(sum(a.amount), 0)::text applied from radcore.payments p left join radcore.payment_allocations a on a.payment_id = p.id where p.party_id = $1 group by p.id order by p.number', [b.id]);
  for (const [tab, p] of [['first', page], ['second', two]] as const) say(`same moment ${how}: ${tab} tab`, { dialog: await dialog(p).count(), alerts: await p.getByRole('alert').allInnerTexts(), notices: await p.locator('.admin-notice').allInnerTexts(), button: await btn(p, 'Register payment').count(), page: (await main(p).innerText()).replace(/\s+/g, ' ').slice(0, 420) });
  say(`same moment ${how}`, { m, on, posts }); expect(m.open).toEqual([]); expect(on.reduce((t, r) => t + Number(r['applied']), 0)).toBe(70);
  await page.reload(); await page.waitForTimeout(1500); say(`same moment ${how}: after a reload`, [(await main(page).innerText()).replace(/\s+/g, ' ').slice(0, 420), await page.locator('.admin-notice').allInnerTexts()]); await two.close();
});
});
test('871 an invoice in two tabs: the second is told, records nothing, and can be closed', async ({ page, context, browser, baseURL }) => {
  const s = await seedSales(browser, baseURL!), two = await context.newPage(), url = `/sales/invoices/${s.overdue.id}`;
  const receipts = async () => (await sql("select count(*)::int n, coalesce(sum(amount), 0)::text total from radcore.payments where party_id = $1 and kind = 'receipt'", [s.dealerId]))[0]!;
  for (const p of [page, two]) { await p.goto(url); await btn(p, 'Register payment').click(); await expect(amount(p)).toHaveValue('1050.00'); const from = dialog(p).getByLabel('Money account'); await expect(from.locator('option', { hasText: /bank/i }).first()).toBeAttached(); await from.selectOption({ label: (await from.locator('option', { hasText: /bank/i }).first().textContent())! }); }
  await pay(page).click(); await expect(dialog(page)).toHaveCount(0, { timeout: 20_000 }); await expect.poll(async () => (await receipts())['total']).toBe('1050.00'); await expect(btn(page, 'Register payment')).toHaveCount(0, { timeout: 15_000 });
  await pay(two).click(); await expect(dialog(two)).toContainText('₹0.00 is now owed'); say('invoice, second tab says', await dialog(two).getByRole('alert').allInnerTexts()); expect(await receipts()).toEqual({ n: 1, total: '1050.00' });
  // The account was chosen, so closing asks "Leave without saving?": no keeps the dialog, yes closes it.
  const asked: string[] = []; let yes = false; two.on('dialog', (d) => { asked.push(d.message()); void (yes ? d.accept() : d.dismiss()); });
  const ways: [string, () => Promise<void>][] = [['Escape', () => two.keyboard.press('Escape')], ['Close', () => dialog(two).locator('.kit-actions').last().locator('button[type="button"]').first().click()], ['×', () => dialog(two).locator('.kit-dialog-close').click()]];
  const held = () => dialog(two).locator('input, select, textarea').evaluateAll((es) => es.map((e) => (e as HTMLInputElement).value)); const was = await held(); say('invoice, form before closing', was); expect(was).toContain('1050.00');
  for (const [i, [name, way]] of ways.entries()) { await way(); await expect.poll(() => asked.length, { message: `${name} asks` }).toBe(i + 1); await expect(dialog(two), `${name}, then no`).toHaveCount(1); expect(await held(), `${name}, then no: the form as it was`).toEqual(was); await expect(dialog(two)).toContainText('₹0.00 is now owed'); }
  yes = true;
  for (const [i, [name, way]] of ways.entries()) {
    if (i > 0) { await two.goto(url); await expect(main(two)).toContainText(/paid/i); if (await btn(two, 'Register payment').count() === 0) { say('invoice, paid: no button to open it again with', name); break; } }
    await way(); await expect(dialog(two), `${name}, then yes`).toHaveCount(0);
  }
  say('invoice, asked', asked); await two.waitForTimeout(1500); say('invoice, second tab closed', [await btn(two, 'Register payment').count(), await focused(two)]); expect(await receipts()).toEqual({ n: 1, total: '1050.00' }); await two.close();
});
