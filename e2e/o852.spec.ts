// NOT COMMITTED to dev: PR 852 (RAD-272), the Approvals page's rows and Review. Fourteen kinds really waiting.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { approve, batchId, behind, BUYER, ids, item, seed, sell, STORE, u } from './o250.ts';
import { btn, call, enc, main, sql, theme, today } from './o3.ts';
import { apiSignIn, lastMonth, seedBooksOpen, seedPaidEmployee, seedPayrollReset, seedPerson, seedReadyFile, seedRole, seedSetting, seedStatutoryConfirmed, type Person } from './people.ts';

test.describe.configure({ mode: 'serial', timeout: 300_000 });
const SHOTS = process.env['CI'] ? 'e2e/shots' : 'D:/e2e-odoo3-pg5953/shots852';
type State = Awaited<ReturnType<APIRequestContext['storageState']>>;
const MONTH = lastMonth();
const ASKER = `OB Asker ${u}`, STAFF = `OB Worker ${u}`;
// Told apart anywhere they'd leak.
const SALARY = '43217', BANK = '556677889944', PAY = '234567', PAY_TWO = '245678';
const K = {
  cash: 'Cash payments over the limit to approve', salary: 'Salary changes to approve', bank: 'Bank account changes to approve', month: 'Payroll months to approve',
  opening: 'Opening balances to approve', price: 'Price changes to approve', unlock: 'Period unlocks to approve', adj: 'Stock adjustments to approve', count: 'Stock counts to approve',
  transfer: 'Stock transfers to approve', order: 'Order overrides to decide', credit: 'Credit notes to approve', po: 'Purchase orders to approve', expense: 'Cash expenses to approve',
};
let asker: Person, ownerP: Person, others: string[] = [], employee = '', secondOrder = '', openingId = '', payment = '', refused = '';
const st: Record<string, State> = {};
const use = async (page: Page, s: string) => { await page.context().clearCookies(); await page.context().addCookies(st[s]!.cookies); };
const table = (page: Page, name: string) => page.getByRole('table', { name, exact: true });
const noSideways = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
const ready = async (page: Page) => { await expect(page.getByRole('heading', { level: 1, name: 'Approvals', exact: true })).toBeVisible(); await expect(main(page).getByText('Loading')).toHaveCount(0); };
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  await seed(browser, baseURL!);
  await seedBooksOpen(MONTH);
  await seedPayrollReset(MONTH);
  await seedRole('ob_cash', 'OB cash only', ['session:read', 'payments:approve', 'payments:read']);
  await seedRole('ob_month', 'OB month only', ['session:read', 'payroll:approve', 'pay:read']);
  await seedRole('ob_none', 'OB approves nothing', ['session:read', 'payments:read', 'items:read']);
  await seedRole('ob_blind', 'OB approves, reads nothing', ['session:read', 'sales:override', 'purchasing:approve']);
  await seedRole('ob_decides', 'OB decides, reads no record', ['session:read', 'credit_notes:approve', 'payments:approve', 'prices:approve']);
  const inAs = async (key: string, p: Person) => { const a = await apiSignIn(baseURL!, p.email); st[key] = await a.storageState(); await a.dispose(); };
  for (const [k, role] of [['cash', 'ob_cash'], ['month', 'ob_month'], ['none', 'ob_none'], ['blind', 'ob_blind'], ['decides', 'ob_decides']] as const) await inAs(k, await seedPerson(role));
  ownerP = await seedPerson('owner', { name: `OB Owner ${u}` });
  await inAs('owner', ownerP);
  // The server allows a person 600 requests a minute, and these checks click faster than anyone: an owner for each group.
  for (const n of ['two', 'three', 'four']) await inAs(`owner_${n}`, await seedPerson('owner', { name: `OB Owner ${n} ${u}` }));
  asker = await seedPerson('admin', { name: ASKER });
  await inAs('asker', asker);
  employee = await seedPaidEmployee(await seedPerson('stores', { name: STAFF }), '31000.00', MONTH);
  await seedSetting('hr.rules_confirmed', true);
  await seedStatutoryConfirmed();
});

test('1. cash payments, a salary, a bank account, a payroll month, a period unlock and an adjustment are asked for on screen', async ({ page }) => {
  await use(page, 'asker');
  const cash = async (amount: string) => {
    await page.goto('/accounts/payments/new');
    await page.getByRole('radio', { name: /^A receipt/ }).check();
    const who = page.getByRole('combobox', { name: 'Customer' });
    await who.fill(`OB buyer ${u}`);
    await page.getByRole('option', { name: `OB buyer ${u}`, exact: true }).click();
    await page.getByLabel('Amount', { exact: true }).fill(amount);
    await page.getByLabel('Money account').selectOption({ label: 'Cash' });
    const answer = page.waitForResponse((x) => x.request().method() === 'POST' && new URL(x.url()).pathname === '/api/payments');
    await btn(page, 'Record it').click();
    await expect(main(page).getByText(/^The Receipt is waiting for an owner’s approval/)).toBeVisible();
    return ((await (await answer).json()) as { id: string }).id;
  };
  payment = await cash(PAY);
  refused = await cash(PAY_TWO);

  await page.goto(`/hr/employees/${employee}`);
  await btn(page, 'Change salary').click();
  await page.getByRole('dialog').getByLabel('From').fill(today);
  await page.getByRole('dialog').getByLabel('Basic', { exact: true }).fill(SALARY);
  await btn(page, 'Send for approval').click();
  await expect(page.getByRole('table', { name: 'Salary' }).getByRole('row').filter({ hasText: '43,217.00' })).toContainText('Waiting for approval');
  await btn(page, 'Change bank account').click();
  await page.getByRole('dialog').getByLabel('From').fill(today);
  await page.getByRole('dialog').getByLabel('Account number').fill(BANK);
  await page.getByRole('dialog').getByLabel('IFSC').fill('SBIN0001234');
  await btn(page, 'Send for approval').click();
  await expect(page.getByRole('table', { name: 'Bank account' }).getByRole('row').filter({ hasText: 'Ends 9944' })).toContainText('Waiting for approval');

  await page.goto('/hr/payroll');
  await expect(page.getByRole('table', { name: 'Payroll months' })).toBeVisible();
  await seedStatutoryConfirmed();
  await page.getByLabel('Month', { exact: true }).fill(MONTH);
  await btn(page, 'Prepare the month').click();
  await expect(page.getByRole('table', { name: `Payslips for ${MONTH}` })).toContainText(STAFF);

  await call(page.request, 'post', '/books/period/lock', { through: '2026-04-30', reason: 'E2E: April done' });
  await page.goto('/accounts/period');
  await page.getByLabel('Move it back to').fill('2026-04-10');
  await page.getByRole('form').filter({ has: page.getByLabel('Move it back to') }).getByLabel('Reason').fill('E2E: a late bill');
  await btn(page, 'Ask to move it back').click();
  await expect(main(page).getByText(/waits for someone else holding the unlock key/)).toBeVisible();
});

test('2. seven more kinds wait too (asked for through the server)', async ({ page }) => {
  await use(page, 'asker');
  const r = page.request, plain = item('plain').id, b1 = await batchId(plain, 'B1');
  const adj = await call<{ id: string }>(r, 'post', '/stock/adjustments', { locationId: ids.store, businessDate: today, reason: 'E2E: found behind the rack',
    lines: [{ itemId: plain, qty: '2', direction: 'in', condition: null, batches: [{ batchId: b1, qty: '2' }], serials: [] }] });
  await call(r, 'post', `/stock/adjustments/${adj.id}/approval`, { id: adj.id });
  const list = await call<{ draftId: string }>(r, 'post', '/price-lists', { name: `OB waiting list ${u}`, taxInclusive: false });
  await call(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId: plain, rate: '150.00' }] });
  await call(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
  const count = await call<{ id: string }>(r, 'post', '/stock/counts', { locationId: ids.back, countedAt: new Date(Date.now() - 60_000).toISOString(), businessDate: today, reason: 'E2E: count',
    lines: [{ itemId: item('credit').id, batchId: await batchId(item('credit').id, 'B9'), qty: '4', serials: [] }] });
  await call(r, 'post', `/stock/counts/${count.id}/approval`, { id: count.id });
  const fr = await call<{ id: string }>(r, 'post', '/stock/locations', { code: `OBF-${u}`, name: `OB franchisee ${u}`, kind: 'franchisee' });
  await call(r, 'put', '/settings/stock.franchisee_transfer_approval', { value: true, reason: 'E2E' });
  const tr = await call<{ approval: unknown }>(r, 'post', '/stock/transfers', { fromId: ids.store, toId: fr.id, businessDate: today, reason: 'E2E: to a franchisee',
    lines: [{ itemId: plain, qty: '1', batches: [{ batchId: b1, qty: '1' }], serials: [] }] });
  expect(tr.approval).not.toBeNull();
  const order = await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: ids.buyer, businessDate: today, notes: null, lines: [{ itemId: plain, qty: '1', rate: '10.00', discountPercent: '0' }] });
  await call(r, 'post', `/sales/orders/${order.id}/override`, { id: order.id });
  secondOrder = (await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: ids.buyer, businessDate: today, notes: null, lines: [{ itemId: plain, qty: '2', rate: '11.00', discountPercent: '0' }] })).id;
  await call(r, 'post', `/sales/orders/${secondOrder}/override`, { id: secondOrder });
  const sale = await sell(r, plain, ids.store, b1, '1');
  const inv = await call<{ lines: { id: string }[] }>(r, 'get', `/sales/invoices/${sale.invoice.id}?input=${enc({ id: sale.invoice.id })}`);
  const cn = await call<{ id: string }>(r, 'post', '/sales/credit-notes', { invoiceId: sale.invoice.id, kind: 'value', businessDate: today, locationId: null, reason: 'E2E: a rebate', refund: null,
    lines: [{ invoiceLineId: inv.lines[0]!.id, taxable: '10.00' }] });
  await call(r, 'post', `/sales/credit-notes/${cn.id}/approval`, { id: cn.id });
  const po = await call<{ id: string }>(r, 'post', '/purchasing/orders', { supplierId: ids.supplier, businessDate: today, expectedBy: null, notes: null, texts: [], lines: [{ itemId: plain, qty: '5', rate: '30.00' }] });
  expect((await call<{ status: string }>(r, 'post', `/purchasing/orders/${po.id}/place`, { id: po.id })).status).toBe('pending_approval');
  // An expense in cash past the day's limit.
  const spend = String((await sql(`select id from radcore.accounts where type = 'expense' and control_kind = 'none' and active order by code limit 1`))[0]!['id']);
  const cat = await call<{ id: string }>(r, 'post', '/expense-categories', { name: `OB costs ${u}`, credit: 'allowed', blockedClause: null, accountIds: [spend] });
  const money = await call<{ items: { id: string; cash: boolean }[] }>(r, 'get', `/money-accounts?input=${enc({})}`);
  const ex = await call<{ id: string }>(r, 'post', '/expenses', { businessDate: today, supplierId: null, supplierInvoiceNumber: `EX-${u}`, supplierInvoiceDate: today, supplierGstin: null,
    payFromAccountId: money.items.find((m) => m.cash)!.id, statedTotal: '12345.00', fileId: await seedReadyFile('expense_bill'), notes: null,
    lines: [{ categoryId: cat.id, accountId: spend, description: 'E2E', taxable: '12345.00', gstRate: '0', cgst: '0', sgst: '0', igst: '0', tdsSectionId: null, sac: null }] });
  expect((await call<{ status: string }>(r, 'post', `/expenses/${ex.id}/post`, { id: ex.id })).status).toBe('pending_approval');
  // Four more receipts past the day's limit, for the decisions made elsewhere.
  for (const amount of ['210000.00', '220000.00', '230000.00', '240000.00']) others.push((await call<{ id: string }>(r, 'post', '/payments', { kind: 'receipt', partyId: ids.buyer, businessDate: today, amount, accountId: money.items.find((m) => m.cash)!.id })).id);
  // Opening balances come from a Vyapar file, so the document and its request are put in place as an import leaves them.
  const by = `user:${asker.id}`;
  openingId = String((await sql(`insert into radcore.opening_balances (kind, business_date) values ('balances', '2026-05-31') returning id`))[0]!['id']);
  await sql(`insert into radcore.approvals (kind, record_id, version_digest, requested_by) values ('opening-balances', $1, repeat('a', 64), $2)`, [openingId, by]);
});


type Tools = { page: Page; browser: Browser; baseURL: string | undefined; browserName: string; pageProblems: string[] };
/** The checks run one after another in one test, so one that fails doesn't hide what the others find. */
const sections: { name: string; run: (t: Tools) => Promise<void> }[] = [];
const section = (name: string, run: (t: Tools) => Promise<void>) => { sections.push({ name, run }); };

const MONEY: (keyof typeof K)[] = ['cash', 'salary', 'month', 'order', 'credit', 'po', 'expense'];
const row = (page: Page, k: string, has?: string) => { const all = table(page, k).getByRole('row').filter({ has: page.locator('td') }); return has === undefined ? all.first() : all.filter({ hasText: has }); };
const panel = (page: Page) => page.locator('.approvals-panel');
const outcome = (page: Page) => page.locator('.approvals-outcome');
const open = async (page: Page, k: string, has?: string) => { await row(page, k, has).getByRole('button', { name: /^Review: / }).click(); await expect(panel(page)).toBeVisible(); await expect(panel(page).getByText('Loading')).toHaveCount(0); };
const state = async (recordId: string) => (await sql('select status from radcore.approvals where record_id = $1', [recordId]))[0]!['status'];

/** Where each row's amount and button stand, and what is wrong with how the page lies. */
const layout = (page: Page) => page.evaluate(() => {
  const odd: string[] = [], places: { kind: string; amount: string; amountRight: number; amountLeft: number; cellLeft: number; cellRight: number; buttonLeft: number; buttonRight: number; sameLine: boolean }[] = [];
  const wide = document.documentElement.clientWidth, root = document.querySelector('#main')!;
  if (document.documentElement.scrollWidth > wide) odd.push(`sideways ${document.documentElement.scrollWidth - wide}`);
  for (const r of root.querySelectorAll('.approvals > div > .kit-table tbody tr')) {
    const [what, amount, act] = [...r.children] as HTMLElement[], button = act!.querySelector('button, a')!.getBoundingClientRect(), cell = amount!.getBoundingClientRect();
    const range = document.createRange(); range.selectNodeContents(amount!); const words = range.getBoundingClientRect();
    const kind = r.closest('.approvals > div')!.querySelector('h2')!.textContent!, text = amount!.textContent!.trim();
    places.push({ kind, amount: text, amountLeft: words.left, amountRight: words.right, cellLeft: cell.left, cellRight: cell.right, buttonLeft: button.left, buttonRight: button.right, sameLine: words.top < button.bottom && words.bottom > button.top });
    if (button.right > wide || button.left < 0) odd.push(`${kind}: the button is off the page`);
    if (text !== '' && words.right > button.left) odd.push(`${kind}: the amount runs under the button`);
    if (text !== '' && range.getClientRects().length > 1) odd.push(`${kind}: the amount is on two lines`);
    void what;
  }
  for (const s of root.querySelectorAll('.approvals .kit-table-scroll')) if (s.scrollWidth > s.clientWidth + 1) odd.push(`${s.getAttribute('aria-label') ?? 'a table'} scrolls inside by ${s.scrollWidth - s.clientWidth}`);
  const words: { text: string; r: DOMRect }[] = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) {
    const el = n.parentElement!;
    if ((n.textContent ?? '').trim() === '' || el.closest('caption, thead') !== null || !el.checkVisibility()) continue;
    const range = document.createRange(); range.selectNodeContents(n);
    for (const r of range.getClientRects()) { words.push({ text: n.textContent!.slice(0, 40), r }); if (r.right > wide + 1) odd.push(`"${n.textContent!.slice(0, 40)}" past the edge`); }
  }
  words.forEach((a, i) => words.slice(i + 1).forEach((b) => {
    const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
    if (w > 2 && h > 6) odd.push(`"${a.text}" over "${b.text}"`);
  }));
  return { odd, places };
});

section('3. each row says what it is about, with an amount only where there is one', async ({ page }) => {
  await use(page, 'owner');
  await page.goto('/approvals');
  await ready(page);
  const says: Record<keyof typeof K, (string | RegExp)[]> = {
    cash: [BUYER, 'Receipt', 'Cash past the day’s limit', '2,34,567.00'], salary: [STAFF, 'Salary change'], bank: [STAFF, 'Bank account change'], month: [/Payroll month [A-Z][a-z]+ \d{4} /], opening: ['Opening balances'],
    price: [`OB waiting list ${u}`, 'Price list'], unlock: ['Period unlock', 'E2E: a late bill'], adj: [STORE, 'Stock adjustment', 'E2E: found behind the rack'], count: ['Stock count', 'E2E: count'],
    transfer: [STORE, `OB franchisee ${u}`, 'Stock transfer', 'E2E: to a franchisee'], order: [BUYER, 'Sales order'], credit: [BUYER, 'Credit note', 'against invoice', 'E2E: a rebate'],
    po: [`OB supplier ${u}`, 'Purchase order', 'Above the limit of the person placing it', '150.00'], expense: [`Supplier’s invoice EX-${u}`, 'Cash past the day’s limit', '12,345.00'],
  };
  for (const [key, k] of Object.entries(K) as [keyof typeof K, string][]) {
    const r = row(page, k), text = (await r.innerText()).replace(/\s+/g, ' ');
    console.log('ROW', key, '>>', text);
    for (const w of says[key]) expect.soft(text, key).toMatch(typeof w === 'string' ? new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) : w);
    expect.soft(text, key).toContain(`Asked by ${ASKER}`);
    expect.soft((await r.locator('td').nth(1).innerText()).includes('₹'), `${key} amount`).toBe(MONEY.includes(key));
    expect.soft(text, key).not.toMatch(/null|undefined|approvals\.|5566/);
  }
  await expect(page.getByRole('table')).toHaveCount(Object.keys(K).length);
  await expect(main(page).getByRole('heading', { level: 2, name: 'Cash payments over the limit · 6' })).toBeVisible();
});

section('4. Review of every kind opens its own panel, one at a time, and closes', async ({ page }) => {
  await use(page, 'owner');
  await page.goto('/approvals');
  await ready(page);
  for (const [key, k] of Object.entries(K)) await test.step(key, async () => {
    if (key === 'opening') { await expect(row(page, k).getByRole('link', { name: /^Open: / })).toHaveAttribute('href', `/accounts/vyapar/opening/${openingId}`); return; }
    const name = (await row(page, k).locator('strong').first().innerText()).trim();
    await open(page, k);
    await expect(panel(page)).toHaveCount(1);
    await expect(panel(page)).toBeFocused();
    await expect(panel(page)).toBeInViewport();
    await expect(panel(page).locator('.approvals-panel-title')).toContainText(name);
    await expect(panel(page).getByRole('button', { name: /^Reject/ })).toBeVisible();
    await expect(panel(page).locator('.kit-button-primary')).toHaveCount(1);
    await expect(page.locator('#main [aria-expanded="true"]')).toHaveCount(1);
  });
  await page.locator('#main').getByRole('button', { name: /^Close: / }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator(':focus')).toHaveText('Review');
});

for (const width of [1366, 360, 320]) section(`5. at ${width} px: the amount and the button in one place, nothing over anything; pictures as a list and with Review open`, async ({ page, pageProblems, browserName }) => {
  await use(page, 'owner_two');
  const odd: string[] = [];
  let pictures = 0;
  const shot = async (name: string) => { await page.screenshot({ path: `${SHOTS}/${browserName}-${width}-${name}.png`, fullPage: true }); pictures += 1; };
  const look = async (what: string) => {
    const { odd: o, places } = await layout(page);
    odd.push(...o.map((x) => `${what}: ${x}`));
    const spread = (v: number[]) => Math.max(...v) - Math.min(...v), paid = places.filter((p) => p.amount !== '');
    const edges = { buttonRight: spread(places.map((p) => p.buttonRight)), amount: width > 768 ? spread(paid.map((p) => p.amountRight)) : spread(paid.map((p) => p.amountLeft)) };
    console.log('PLACES', browserName, width, what, JSON.stringify(edges), 'amount to button', Math.round(Math.min(...paid.map((p) => p.buttonLeft - p.amountRight))), 'to', Math.round(Math.max(...paid.map((p) => p.buttonLeft - p.amountRight))), 'rows', places.length);
    if (edges.buttonRight > 1 || edges.amount > 1) odd.push(`${what}: not in one place ${JSON.stringify(edges)}`);
    for (const p of paid) if (!p.sameLine) odd.push(`${what}: ${p.kind}: the amount isn't beside its button`);
  };
  await page.setViewportSize({ width, height: 800 });
  await page.goto('/approvals');
  await ready(page);
  await expect(page.getByRole('table')).toHaveCount(Object.keys(K).length);
  await look('list');
  await expectAccessible(page);
  await shot('list');
  await theme(page, 'Dark');
  await expectAccessible(page);
  await shot('list-dark');
  await open(page, K.price);
  await page.waitForLoadState('networkidle');
  await look('review price, dark');
  await expectAccessible(page);
  await shot('review-price-dark');
  await btn(page, 'Reject').click();
  await expectAccessible(page);
  await page.getByRole('dialog').getByRole('textbox').press('Escape');
  await theme(page, 'Light');
  await page.locator('#main').getByRole('button', { name: /^Close: / }).click();
  for (const [key, k] of Object.entries(K)) if (key !== 'opening') {
    await open(page, k);
    await page.waitForLoadState('networkidle');
    await look(`review ${key}`);
    if (key === 'price' && width < 1000) await expect(panel(page).locator('.kit-table-scroll')).toContainText('150.00');
    if (['cash', 'order', 'count', 'month', 'price', 'expense'].includes(key)) { await expectAccessible(page); await shot(`review-${key}`); }
  }
  const css = pageProblems.filter((p) => /Refused to apply a stylesheet|style-src-elem blocked inline/.test(p));
  if (browserName === 'webkit') { expect(css.length).toBeLessThanOrEqual(2 * pictures); pageProblems.splice(0, pageProblems.length, ...pageProblems.filter((p) => !css.includes(p))); }
  expect(odd).toEqual([]);
});

section('6. an approver who may not read the record: no name, no amount, in the row or in what it fetched', async ({ page }) => {
  await use(page, 'blind');
  const bodies: Promise<string>[] = [];
  page.on('response', (r) => { if (/\/api\/approvals\/[a-z-]+\?/.test(r.url())) bodies.push(r.text().catch(() => '')); });
  await page.goto('/approvals');
  await ready(page);
  for (const k of [K.order, K.po]) await expect(row(page, k)).toContainText('You don’t have the right to see these details.');
  await expect(row(page, K.po).getByRole('link', { name: /^Open: / })).toHaveAttribute('href', '/purchases/approvals');
  await expect(main(page)).not.toContainText('₹');
  await expect(main(page)).not.toContainText(BUYER);
  const got = (await Promise.all(bodies)).join('\n');
  expect(got).toContain('"about":null');
  for (const x of [BUYER, `OB supplier ${u}`, '150.00']) expect(got).not.toContain(x);
});

const notice = (page: Page) => panel(page).locator('.admin-notice');
const focusLost = (page: Page) => page.evaluate(() => document.activeElement === document.body || document.activeElement === null);
const approveButton = (page: Page) => panel(page).locator('.kit-button-primary');
section('6b. someone who may decide but can’t open the record is told so: no Approve, and Reject stays', async ({ page, pageProblems }) => {
  await use(page, 'decides');
  await page.goto('/approvals');
  await ready(page);
  for (const key of ['credit', 'cash', 'expense', 'price'] as const) {
    if (await row(page, K[key]).count() === 0 || await row(page, K[key]).getByRole('button', { name: /^Review: / }).count() === 0) { console.log('NOT REVIEWABLE', key, (await row(page, K[key]).allInnerTexts()).join('|').replace(/\s+/g, ' ')); continue; }
    await open(page, K[key]);
    await page.waitForLoadState('networkidle');
    console.log('BLIND', key, '>>', (await panel(page).innerText()).replace(/\s+/g, ' ').slice(0, 400));
    await expect.soft(approveButton(page), key).toHaveCount(0);
    await expect.soft(panel(page).getByRole('button', { name: /^Reject/ }), key).toBeVisible();
    await expect.soft(panel(page).getByRole('alert'), key).toHaveCount(1);
    await expect.soft(main(page), key).not.toContainText(BUYER);
    if (key === 'price') await expect.soft(panel(page).getByRole('alert')).toHaveText('What approving would change couldn’t be shown, so it can’t be approved from here.');
    if (key === 'credit') { await page.setViewportSize({ width: 320, height: 700 }); expect.soft((await layout(page)).odd).toEqual([]); await expectAccessible(page); await page.setViewportSize({ width: 1280, height: 720 }); }
  }
  // These refusals are the case itself.
  pageProblems.splice(0, pageProblems.length, ...pageProblems.filter((p) => !/^HTTP 403: GET .*\/api\/(sales\/credit-notes\/|accounts$|price-lists\/versions\/)/.test(p)));
});

section('6c. a failed re-read takes the figures and Approve away, and one that works brings them back, for every kind that reads its record', async ({ page }) => {
  await use(page, 'owner_four');
  await page.goto('/approvals');
  await ready(page);
  const record = (x: URL) => /^\/api\/(sales\/credit-notes|payments|expenses|purchasing\/orders|price-lists)\/.*[0-9a-f-]{36}/.test(x.pathname);
  for (const key of ['credit', 'cash', 'expense', 'po', 'price'] as const) {
    await open(page, K[key]);
    await expect(approveButton(page), key).toHaveCount(1);
    await approveButton(page).focus();
    await expect(approveButton(page), key).toBeFocused();
    let cut = 0;
    await page.route(record, (r) => { cut += 1; return r.abort('aborted'); });
    const again = () => page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await expect(async () => { await again(); await expect(approveButton(page), key).toHaveCount(0, { timeout: 4000 }); }).toPass({ timeout: 40_000 });
    expect(cut, key).toBeGreaterThan(0);
    await expect.soft.poll(() => page.evaluate(() => /^H\d$/.test(document.activeElement?.tagName ?? '') && document.activeElement!.closest('.approvals-panel') !== null), { message: `${key}: the keyboard is on the request's heading` }).toBe(true);
    if (key === 'price') await expect.soft(panel(page).getByRole('alert')).toContainText('so it can’t be approved from here');
    await expect.soft(panel(page).getByRole('alert'), key).toHaveCount(1);
    await expect.soft(panel(page).getByRole('button', { name: /^Reject/ }), key).toBeVisible();
    console.log('CUT OFF', key, '>>', (await panel(page).innerText()).replace(/\s+/g, ' ').slice(0, 300));
    await page.unroute(record);
    await expect(async () => { await again(); await expect(approveButton(page), key).toHaveCount(1, { timeout: 4000 }); }).toPass({ timeout: 40_000 });
    await expect(panel(page).getByRole('alert')).toHaveCount(0);
  }
});

section('6d. a re-read that fails while a reason to reject is being typed leaves the window, the words and the keyboard alone', async ({ page }) => {
  await use(page, 'owner_four');
  await page.goto('/approvals');
  await ready(page);
  const record = (x: URL) => /^\/api\/(sales\/credit-notes|payments|expenses|purchasing\/orders|price-lists)\/.*[0-9a-f-]{36}/.test(x.pathname);
  for (const key of ['credit', 'cash', 'expense', 'po', 'price'] as const) {
    await open(page, K[key]);
    await expect(approveButton(page), key).toHaveCount(1);
    await panel(page).getByRole('button', { name: /^Reject/ }).click();
    const d = page.getByRole('dialog'), why = d.getByRole('textbox');
    await why.fill('Too much, ');
    await page.route(record, (r) => r.abort('aborted'));
    await expect(async () => { await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange'))); await expect(page.locator('.approvals-panel [role="alert"]'), key).toHaveCount(1, { timeout: 4000 }); }).toPass({ timeout: 40_000 });
    await page.keyboard.type('ask again');
    await expect.soft(why, key).toHaveValue('Too much, ask again');
    await expect.soft(why, key).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(d).toHaveCount(0);
    await expect.soft.poll(() => focusLost(page), { message: `${key}: focus after the window closes` }).toBe(false);
    await page.unroute(record);
    await expect(async () => { await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange'))); await expect(approveButton(page), key).toHaveCount(1, { timeout: 4000 }); }).toPass({ timeout: 40_000 });
  }
});

section('7. someone else decides first: refused, said on the page, the typed reason kept, the row gone without a reload', async ({ page, browser, baseURL }) => {
  await use(page, 'owner_three');
  await page.goto('/approvals');
  await ready(page);
  await page.evaluate(() => { (window as unknown as { stayed: boolean }).stayed = true; });
  await open(page, K.cash, '2,10,000.00');
  await behind(browser, baseURL!, async (_a, o) => { await approve(o, 'cash-limit', others[0]!); });
  const d = page.getByRole('dialog');
  await btn(page, 'Approve and post').click();
  await d.getByRole('button', { name: 'Approve and post' }).click();
  await expect(d.getByRole('alert')).toContainText('This was already decided.');
  await expect(page.getByText('Cash payments over the limit · 5')).toBeVisible();
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await expect(d).toHaveCount(0);
  await expect(notice(page)).toContainText('Someone else has approved this.');
  await expect(row(page, K.cash, '2,34,567.00')).toHaveCount(1);
  await expect(row(page, K.cash, '2,10,000.00')).toHaveCount(0);
  await expect(panel(page)).toContainText('2,10,000.00');
  await expect.poll(() => focusLost(page)).toBe(false);
  await expect(outcome(page)).toHaveCount(0);
  await expectAccessible(page);
  await notice(page).getByRole('button', { name: 'Close' }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator('h1:focus, .kit-table-scroll:focus')).toHaveCount(1);
  expect((await sql('select count(*)::int n from radcore.journal_entries where source_id = $1', [others[0]!]))[0]).toEqual({ n: 1 });
  // Rejecting one that someone else has approved, on a phone.
  await page.setViewportSize({ width: 320, height: 700 });
  await open(page, K.cash, '2,20,000.00');
  await panel(page).getByRole('button', { name: 'Reject' }).click();
  await d.getByRole('textbox').fill('E2E: too late');
  await behind(browser, baseURL!, async (_a, o) => { await approve(o, 'cash-limit', others[1]!); });
  await d.getByRole('button', { name: 'Reject' }).click();
  await expect(d.getByRole('alert')).toContainText('This was already decided.');
  await page.waitForTimeout(1000);
  await expect(d.getByRole('textbox')).toHaveValue('E2E: too late');
  await page.keyboard.press('Escape');
  await expect(notice(page)).toContainText('Someone else has approved this.');
  await expect(row(page, K.cash, '2,34,567.00')).toHaveCount(1);
  await expect(row(page, K.cash, '2,20,000.00')).toHaveCount(0);
  expect((await layout(page)).odd).toEqual([]);
  expect(await state(others[1]!)).toBe('approved');
  expect(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed), 'the page was never loaded again').toBe(true);
});

section('7b. the same on the payments’ own approvals page', async ({ page, browser, baseURL }) => {
  await use(page, 'owner_three');
  await page.goto('/accounts/payments/approvals');
  const waiting = page.locator('#main').getByRole('button', { name: /^Review request / });
  await expect(waiting.first()).toBeVisible();
  const before = await waiting.count();
  await waiting.last().click();
  await expect(page.getByLabel('What approving posts')).toContainText('2,40,000.00');
  await btn(page, 'Reject').click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox').fill('E2E: a reason to keep');
  await behind(browser, baseURL!, async (_a, o) => { await approve(o, 'cash-limit', others[3]!); });
  await d.getByRole('button', { name: 'Reject' }).click();
  await expect(d.getByRole('alert')).toContainText('This was already decided.');
  await page.waitForTimeout(1000);
  await expect(d.getByRole('textbox')).toHaveValue('E2E: a reason to keep');
  await page.keyboard.press('Escape');
  await expect(d).toHaveCount(0);
  await expect(waiting).toHaveCount(before - 1);
  await page.waitForTimeout(300);
  console.log('OWN PAGE AFTER >>', (await main(page).innerText()).replace(/\s+/g, ' ').slice(0, 700), '| keyboard on', await page.evaluate(() => `${document.activeElement?.tagName}:${document.activeElement?.textContent?.slice(0, 50)}`));
  expect(await focusLost(page), 'the keyboard is somewhere').toBe(false);
  await expect(btn(page, 'Approve and post')).toHaveCount(0);
  await expectAccessible(page);
  expect(await state(others[3]!)).toBe('approved');
});

section('7c. the same for a sales order’s override, whose Review is its own', async ({ page, browser, baseURL }) => {
  await use(page, 'owner_three');
  await page.goto('/approvals');
  await ready(page);
  await row(page, K.order).nth(0).waitFor();
  const all = table(page, K.order).getByRole('button', { name: /^Review: / });
  await expect(all).toHaveCount(2);
  await all.last().click();
  await panel(page).getByRole('button', { name: 'Reject' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox').fill('E2E: a reason for the order');
  await behind(browser, baseURL!, async (_a, o) => { await approve(o, 'sales-order-override', secondOrder); });
  await d.getByRole('button', { name: 'Reject' }).click();
  await expect(d.getByRole('alert')).toContainText('already decided this.');
  console.log('ORDER REFUSAL >>', (await d.getByRole('alert').innerText()).replace(/\s+/g, ' '));
  await expect(d.getByRole('textbox')).toHaveValue('E2E: a reason for the order');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1500);
  console.log('ORDER AFTER >>', (await panel(page).allInnerTexts()).join(' | ').replace(/\s+/g, ' '), '| rows', await all.count(), '| notice', await notice(page).count());
  await expect(table(page, K.order).locator('tbody tr'), 'the decided order leaves the list without a reload').toHaveCount(1);
  await expect(page.getByText('Order overrides · 1')).toBeVisible();
  await expect.poll(() => focusLost(page), { message: 'the keyboard is somewhere' }).toBe(false);
  await expectAccessible(page);
  await expect(notice(page)).toContainText('Someone else has approved this.');
});

section('8. the result line stays after a decision, links to the record, and the next decision replaces it', async ({ page }) => {
  await use(page, 'owner_three');
  await page.goto('/approvals');
  await ready(page);
  await open(page, K.cash, '2,34,567.00');
  await btn(page, 'Approve and post').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve and post' }).click();
  await expect(outcome(page)).toContainText('Approved: the payment is posted');
  await expect(outcome(page)).toContainText(BUYER);
  await expect(panel(page)).toHaveCount(0);
  await expect(row(page, K.cash, '2,34,567.00')).toHaveCount(0);
  await expect(page.locator('h1:focus, .kit-table-scroll:focus')).toHaveCount(1);
  // Longer than the corner message lasts, and while another Review opens and closes.
  await page.waitForTimeout(9000);
  await expect(outcome(page)).toBeVisible();
  await open(page, K.order);
  await expect(outcome(page)).toContainText('Approved: the payment is posted');
  await expect(outcome(page).getByRole('link')).toHaveAttribute('href', `/accounts/payments/${payment}`);
  expect(await state(payment)).toBe('approved');
  await page.setViewportSize({ width: 320, height: 700 });
  expect((await layout(page)).odd).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, K.cash, '2,45,678.00');
  await panel(page).getByRole('button', { name: 'Reject' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox').fill('E2E: pay it by bank');
  await d.getByRole('button', { name: 'Reject' }).click();
  await expect(outcome(page)).toContainText('Rejected: the payment isn’t posted');
  await expect(outcome(page)).not.toContainText('Approved');
  expect((await sql('select count(*)::int n from radcore.journal_entries where source_id = $1', [refused]))[0]).toEqual({ n: 0 });
  await outcome(page).getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/accounts/payments/${refused}$`));
  await expect(page.getByRole('heading', { level: 1, name: 'Receipt not approved' })).toBeVisible();
});

section('9. every other kind is approved from this page, and it is that very request', async ({ page }) => {
  await use(page, 'owner_four');
  for (const [key, k] of Object.entries(K)) if (!['opening', 'cash'].includes(key)) await test.step(key, async () => {
    await page.goto('/approvals');
    await ready(page);
    await open(page, k);
    const before = await sql(`select id from radcore.approvals where status = 'pending'`);
    await panel(page).locator('.kit-button-primary').click();
    const answer = page.waitForResponse((r) => /\/decision$/.test(new URL(r.url()).pathname));
    await page.getByRole('dialog').locator('.kit-button-primary').click();
    const res = await answer;
    expect.soft(res.status(), `${key}: ${await res.text()}`).toBe(200);
    if (!res.ok()) return;
    await expect(outcome(page)).toBeVisible();
    console.log('DECIDED', key, '>>', (await outcome(page).innerText()).replace(/\s+/g, ' '));
    await expect(table(page, k)).toHaveCount(0);
    const after = await sql(`select id from radcore.approvals where status = 'pending'`), left = new Set(after.map((x) => x['id']));
    const went = before.filter((x) => !left.has(x['id'])).map((x) => String(x['id']));
    expect(went, key).toEqual([new URL(res.url()).pathname.split('/').at(-2)]);
  });
});

section('10. the last one of its kind is decided elsewhere: its card stays with the reason, though its table has gone', async ({ page, browser, baseURL }) => {
  await use(page, 'cash');
  await page.goto('/approvals');
  await ready(page);
  await open(page, K.cash, '2,30,000.00');
  await panel(page).getByRole('button', { name: 'Reject' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox').fill('E2E: the last');
  await behind(browser, baseURL!, async (_a, o) => { await approve(o, 'cash-limit', others[2]!); });
  await d.getByRole('button', { name: 'Reject' }).click();
  await expect(d.getByRole('alert')).toContainText('This was already decided.');
  await page.waitForTimeout(1000);
  await expect(d.getByRole('textbox')).toHaveValue('E2E: the last');
  await page.keyboard.press('Escape');
  await expect(table(page, K.cash)).toHaveCount(0);
  await expect(notice(page)).toContainText('Someone else has approved this.');
  await notice(page).getByRole('button', { name: 'Close' }).click();
  await expect(page.getByText('Nothing is waiting.')).toBeVisible();
  await expect(page.locator('h1')).toBeFocused();
});

section('11. the opening balances page as before: decided elsewhere, the refusal is said and the reason kept; a reload shows the outcome', async ({ page, browser, baseURL }) => {
  await use(page, 'owner_four');
  await page.goto(`/accounts/vyapar/opening/${openingId}`);
  await expect(page.locator('h1')).toBeVisible();
  await btn(page, 'Reject').click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox').fill('E2E: opening');
  await behind(browser, baseURL!, async (_a, o) => {
    const waiting = await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/opening-balances?input=${enc({ filter: {}, limit: 100 })}`);
    const { id } = waiting.items.find((x) => x.recordId === openingId)!;
    await call(o, 'post', `/approvals/opening-balances/${id}/decision`, { id, decision: 'reject', reason: 'E2E: decided elsewhere' });
  });
  await d.getByRole('button', { name: 'Reject' }).click();
  await expect(d.getByRole('alert')).toContainText('This has been decided already. Reload to see.');
  await page.waitForTimeout(1000);
  await expect(d.getByRole('textbox')).toHaveValue('E2E: opening');
  await page.keyboard.press('Escape');
  await expect(btn(page, 'Reject'), 'nothing is read again by itself, as before').toBeFocused();
  await expectAccessible(page);
  await page.reload();
  await expect(main(page)).toContainText('E2E: decided elsewhere');
  await expect(btn(page, 'Reject')).toHaveCount(0);
});

test.describe('the page', () => {
  test.use({ expectedStatuses: [409, 422] });
  test('3 to 11', async ({ page, browser, baseURL, browserName, pageProblems }) => {
    // Escape with words typed asks "Leave without saving?" (RAD-277): yes. Playwright says no by itself.
    page.on('dialog', (d) => { console.log('ASKED >>', d.type(), d.message()); void d.accept(); });
    test.setTimeout(1_500_000);
    page.setDefaultTimeout(20_000);
    const failed: string[] = [], refusals: string[] = [];
    page.on('response', (r) => { if (r.status() === 409 || r.status() === 422) refusals.push(`${r.status()} ${new URL(r.url()).pathname}`); });
    for (const { name, run } of sections) {
      refusals.length = 0;
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.emulateMedia({ colorScheme: 'light' });
      const bad: string[] = [];
      try { await test.step(name, () => run({ page, browser, baseURL, browserName, pageProblems })); } catch (e) {
        bad.push(String(e instanceof Error ? e.message : e).replace(/\x1b\[[0-9;]*m/g, ''));
        await page.screenshot({ path: `${SHOTS}/${browserName}-failed-${name[0]!}-${failed.length}.png`, fullPage: true }).catch(() => {});
        if (browserName === 'webkit') await page.waitForTimeout(300);
      }
      bad.push(...pageProblems.splice(0).filter((p) => !(browserName === 'webkit' && bad.length > 0 && /Refused to apply a stylesheet|style-src-elem blocked inline/.test(p))));
      if (!/^(7|10|11)/.test(name)) bad.push(...refusals.map((r) => `refused: ${r}`));
      console.log(bad.length === 0 ? 'SECTION OK' : 'SECTION FAILED', '>>', name, bad.join('\n    ').slice(0, 3000));
      if (bad.length > 0) failed.push(name);
      await page.goto('about:blank');
    }
    expect(failed).toEqual([]);
  });
});
