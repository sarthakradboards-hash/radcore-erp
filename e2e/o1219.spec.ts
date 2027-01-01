// Test round only (#1219): the small leftovers, on real rows where there are any. Made-up data.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { add, approve, batchId, behind, BUYER, CHASSIS, draftDelivery, from, ids, item, receive, seed, STORE } from './o250.ts';
import { as, btn, call, enc, main, sql } from './o3.ts';
import { stateFor } from './people.ts';
import { bothThemes, faults, LONG, r6, rows } from './rows.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000, expectedStatuses: [403, 422] });
test.describe.configure({ timeout: 500_000 });
const engine = () => test.info().project.name, say = (what: string, v: unknown) => console.log(`O1219 ${engine()} ${what} => ${JSON.stringify(v)}`), today = indiaDate(new Date());
// WebKit's own picture-taking adds an inline style the page's rules refuse, which the fixture would count as the page's error.
const shot = async (page: Page, name: string, fullPage = false) => { if (engine() !== 'webkit') await page.screenshot({ path: `e2e/shots/o1219-${name}-${engine()}.png`, fullPage }); };
const look = async (page: Page, name: string, root = '#main', widths = [1366, 1280, 390, 320]) => { for (const width of widths) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(200); const f = await faults(page, root), side = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); say(`${name} ${width}`, { f, side }); expect.soft(f, `${name} ${width}`).toEqual([]); expect.soft(side, `${name} ${width}`).toBeLessThanOrEqual(0); await shot(page, `${name}-${width}`); } await page.setViewportSize({ width: 1366, height: 800 }); };
let made: Awaited<ReturnType<typeof rows>>;
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(500_000); await seed(browser, baseURL!); made = await rows(baseURL!); });

test('Apply a credit: the chosen bill is written whole under its box', async ({ page }) => {
  const ID = '00000000-0000-4000-8000-000000001219', two = '00000000-0000-4000-8000-000000001220', money = '1234567.89';
  const bill = (id: string, number: string) => ({ table: 'purchase_bills', id, entryNumber: 'JV/26-27/0000277', number, date: '2026-02-15', due: '2026-03-17', overdue: true, amount: money, paid: '0.00', open: money });
  await page.route(`**/api/to-pay/${ID}`, (r) => r.fulfill({ json: { party: { id: ID, name: 'Made-up Ravi', creditDays: 30 }, outstanding: money, overdue: money, dueThisWeek: money, oldestDue: '2026-03-17', notOnABill: money, advances: money,
    bills: [bill(ID, 'MAHARASHTRASUPPLIERSINVOICE2026270000277'), bill(two, 'BILL/26-27/0000278')], credits: [{ table: 'supplier_returns', id: ID, entryNumber: 'JV/26-27/0000278', number: 'DN/26-27/0000278', date: '2026-02-15', amount: money, left: money }], applied: [] } }));
  await page.goto(`/accounts/to-pay/${ID}`); await main(page).getByRole('button', { name: /^Apply/ }).click(); const dialog = page.getByRole('dialog'), box = dialog.locator('select[name="bill"]'); await expect(box).toBeVisible();
  const check = async () => { const words = await box.evaluate((e) => (e as HTMLSelectElement).selectedOptions[0]!.text), hint = dialog.getByText(words, { exact: true }).locator('visible=true').and(dialog.locator(':not(option)')); await expect(hint).toBeVisible(); const cut = await hint.evaluate((e) => e.scrollWidth - e.clientWidth); const told = await box.evaluate((e) => (e.getAttribute('aria-describedby') ?? '').split(' ').map((i) => document.getElementById(i)?.textContent).join(' ')); say('hint', { words, cut, told }); expect.soft(cut).toBeLessThanOrEqual(1); expect.soft(told).toContain(words); };
  await check(); await look(page, 'apply', '[role="dialog"]');
  // Nothing in the dialog, nor the dialog itself, scrolls sideways under a number with nowhere to break.
  for (const width of [1366, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(200); const wide = await dialog.evaluate((d) => [d, ...d.querySelectorAll<HTMLElement>('*')].filter((e) => !/^(SELECT|INPUT|TEXTAREA|OPTION)$/.test(e.tagName) && e.checkVisibility() && e.clientWidth > 2 && e.scrollWidth > e.clientWidth + 1).map((e) => `${e.tagName}.${e.className} by ${e.scrollWidth - e.clientWidth}`)); say(`dialog sideways ${width}`, wide); expect.soft(wide, `dialog at ${width}`).toEqual([]); } await page.setViewportSize({ width: 320, height: 800 }); await box.selectOption({ index: 1 }); await check(); await page.keyboard.press('Tab'); say('after the box', await page.evaluate(() => document.activeElement?.getAttribute('name'))); await bothThemes(page);
});

test('a placed order all on an unchecked arrival: the main button checks the goods', async ({ page, browser, baseURL }) => {
  let po = '', grn = ''; await behind(browser, baseURL!, async (r, o) => {
    po = (await call<{ id: string }>(r, 'post', '/purchasing/orders', { supplierId: ids.supplier, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId: item('bought').id, qty: '4', rate: '100' }] })).id;
    const asked = await call<{ approvalId: string | null }>(r, 'post', `/purchasing/orders/${po}/place`, { id: po }); if (asked.approvalId !== null) await approve(o, 'purchase-order', po);
  });
  const mains = async (who: string) => { await page.goto(`/purchases/orders/${po}`); await expect(page.locator('.page-head')).toBeVisible({ timeout: 30_000 }); await page.waitForTimeout(1200); const got = await page.locator('.page-head .kit-button-primary').allInnerTexts(); say(`main button, ${who}`, got); return got; };
  const arrive = async (qty: string) => behind(browser, baseURL!, async (r) => { const line = (await call<{ lines: { id: string }[] }>(r, 'get', `/purchasing/orders/${po}?input=${enc({ id: po })}`)).lines[0]!.id; return (await call<{ id: string }>(r, 'post', '/purchasing/receipts', { orderId: po, businessDate: today, locationId: ids.store, rejectsLocationId: ids.rejects, supplierRef: null, notes: null, lines: [{ orderLineId: line, received: qty }] })).id; });
  expect(await mains('nothing arrived')).toEqual(['Receive products']); await arrive('1'); expect(await mains('one of four arrived')).toEqual(['Receive products']); grn = await arrive('3');
  expect(await mains('all arrived, none checked')).toHaveLength(1); await look(page, 'po-unchecked'); const go = page.locator('.page-head .kit-button-primary'); say('goes to', await go.getAttribute('href')); await go.click(); await expect(page).toHaveURL(/\/purchases\/receipts\/[0-9a-f-]+\/qc$/); await expect(page.getByRole('heading', { level: 1 })).toBeVisible(); await expect(main(page).getByText(/Someone other than the person/)).toBeVisible(); say('second arrival', grn);
  for (const role of ['stores', 'owner', 'accounts']) { await as(page, baseURL!, role); await mains(role); }
});

test('a delivery with an override waiting does not offer to ask again', async ({ page, browser, baseURL }) => {
  const limit = (creditLimit: string) => behind(browser, baseURL!, (r) => call(r, 'put', `/parties/${ids.buyer}/credit`, { id: ids.buyer, creditDays: 30, creditLimit, reason: 'E2E: terms' }));
  const dn = await behind(browser, baseURL!, async (r) => draftDelivery(r, [{ itemId: item('plain').id, qty: '2', batch: await batchId(item('plain').id, 'B1') }])); await limit('1.00');
  try {
    await page.goto(`/sales/deliveries/${dn}`); const open = () => page.locator('.page-head').getByRole('button', { name: 'Validate' }).click(), dialog = page.getByRole('dialog'); const post = () => dialog.getByRole('button', { name: 'Validate', exact: true }).click();
    await open(); await post(); const ask = dialog.getByRole('button', { name: 'Ask for an override' }); await expect(ask).toBeVisible(); await ask.click(); await expect(dialog).toHaveCount(0);
    for (const fresh of [false, true]) { if (fresh) await page.reload(); await open(); await post(); await expect(dialog.getByText(/^An override has been asked for/)).toBeVisible(); await expect(ask).toHaveCount(0); say(`waiting, ${fresh ? 'opened afresh' : 'same page'}`, await dialog.innerText()); if (fresh) { await look(page, 'override', '[role="dialog"]'); await bothThemes(page); } await dialog.getByRole('button', { name: 'Cancel' }).first().click(); await expect(dialog).toHaveCount(0); }
  } finally { await limit('1000000.00'); await behind(browser, baseURL!, async (r) => { await r.delete(`/api/sales/deliveries/${dn}`, { headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL!).origin }, data: { id: dn } }).then((x) => say('draft thrown away', x.status())); }); }
});

test('a job with no checklist has no Save checklist; one with a checklist has', async ({ page, browser, baseURL }) => {
  const job = (await sql('select id from radcore.jobs where number = $1', [made.jobs[0]!]))[0]!['id']; const save = main(page).getByRole('button', { name: 'Save checklist' });
  const open = async () => { await page.goto(`/workshop/jobs/${String(job)}`); await main(page).getByRole('tab', { name: 'Checklist' }).click(); };
  await open(); await expect(main(page).getByText('This product type has no checklist yet.')).toBeVisible(); await expect(save).toHaveCount(0); await look(page, 'checklist-empty');
  const type = (await sql('select id from radcore.product_types where name = $1', [`Rows type ${r6}`]))[0]!['id']; const c = await browser.newContext({ storageState: stateFor('service_head'), baseURL: baseURL! }); try { await call(c.request, 'put', `/service/product-types/${String(type)}/checklist`, { id: type, items: ['Brakes', 'Lights'] }); } finally { await c.close(); }
  await open(); await main(page).getByRole('group', { name: 'Brakes' }).getByRole('radio').first().check(); await save.click(); await expect(main(page).getByRole('group', { name: 'Brakes' }).getByRole('radio').first()).toBeChecked(); await expect(main(page).getByRole('alert')).toHaveCount(0);
});

const DAY = 86_400_000, CLOCKS = [['approaching', 123 * DAY + 22 * 3_600_000], ['normal', 45 * DAY + 23 * 3_600_000], ['at_risk', 12 * DAY + 11 * 3_600_000], ['overdue', -(128 * DAY + 23 * 3_600_000)]] as const;
for (const [path, where] of [['/workshop/jobs/board', '.board-card'], ['/workshop/jobs', 'tbody tr']] as const) test(`a long time left stays inside on ${path}`, async ({ page }) => {
  await page.route('**/api/jobs/queue*', async (r) => { const res = await r.fetch(), body = (await res.json()) as { jobs: { clock: unknown }[] }; body.jobs.forEach((j, n) => { const [state, leftMs] = CLOCKS[n % CLOCKS.length]!; j.clock = { kind: 'diagnosis', dueAt: new Date(Date.now() + leftMs).toISOString(), leftMs, allowedMs: 150 * DAY, state }; }); await r.fulfill({ response: res, json: body }); });
  await page.goto(path); await expect(main(page).getByText('Approaching: 123 d 22 h left').first()).toBeVisible({ timeout: 30_000 });
  for (const width of [1920, 1366, 1280, 1279, 1024, 768, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(250);
    const bad = await page.evaluate((card) => { const out = new Set<string>(); for (const c of document.querySelectorAll<HTMLElement>(`#main ${card}`)) { const q = c.getBoundingClientRect(), walk = document.createTreeWalker(c, NodeFilter.SHOW_TEXT); for (let n = walk.nextNode(); n; n = walk.nextNode()) { const e = n.parentElement!; if ((n.textContent ?? '').trim() === '' || !e.checkVisibility() || e.closest('.visually-hidden, option')) continue; const range = document.createRange(); range.selectNodeContents(n); for (const t of range.getClientRects()) if (t.width > 1 && (t.right > q.right + 1 || t.left < q.left - 1)) out.add(`${(n.textContent ?? '').slice(0, 34)} by ${Math.round(t.right - q.right)}`); } } return [...out].slice(0, 8); }, where);
    const side = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); say(`time left ${path} ${width}`, { bad, side }); expect.soft(bad, `${path} ${width}`).toEqual([]); expect.soft(side).toBeLessThanOrEqual(0); if ([1366, 1024, 320].includes(width)) await shot(page, `time-${where === '.board-card' ? 'board' : 'list'}-${width}`); }
});

test('the leads board has its switch by the title, and its cards still move by keyboard', async ({ page }) => {
  await page.goto('/crm/board'); await expect(main(page).locator('.board-card').filter({ hasText: r6 }).first()).toBeVisible({ timeout: 30_000 }); await look(page, 'leads-board');
  const at = await page.evaluate(() => { const q = (s: string) => document.querySelector(s)!.getBoundingClientRect(); return { level: Math.abs(q('#main h1').top + q('#main h1').height / 2 - q('.view-switch').top - q('.view-switch').height / 2), right: Math.round(q('.page-head').right - q('.view-switch').right), heads: document.querySelectorAll('h1').length }; }); say('switch', at); expect.soft(at.level).toBeLessThan(12); expect.soft(at.right).toBeLessThanOrEqual(1);
  await main(page).locator('.view-switch').getByRole('link', { name: 'List' }).click(); await expect(page).toHaveURL(/\/crm\/leads/); await bothThemes(page);
});

test('dashboards, customer and item pages, and the payroll link', async ({ page, baseURL }) => {
  for (const d of ['', '/sales', '/accounts', '/stores', '/hr']) { await page.goto(`/dashboard${d}`); await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 30_000 }); await page.waitForTimeout(600); const gap = await page.evaluate(() => { const h = document.querySelector('#main h1')!; const r = document.createRange(); r.selectNodeContents(h); return Math.round(r.getBoundingClientRect().top - (document.querySelector('.shell-crumbs') ?? document.querySelector('.shell-header')!).getBoundingClientRect().bottom); }); say(`dashboard${d} gap above the title`, gap); await look(page, `dashboard${d.replace('/', '-')}`, '#main', [1366, 320]); }
  for (const [name, path, title] of [['customer', `/admin/parties/${ids.buyer}`, 'History'], ['item', `/admin/items/${item('plain').id}`, 'Pictures']] as const) { await page.goto(path); const h = main(page).getByRole('heading', { level: 2, name: title }); await expect(h).toBeAttached({ timeout: 30_000 }); expect.soft(await h.evaluate((e) => e.getBoundingClientRect().width)).toBeLessThan(3); await look(page, name, '#main', [1366, 320]); await bothThemes(page); }
  await page.goto('/hr/payroll'); await expect(main(page).getByRole('link', { name: /Pay approvals/ })).toBeVisible(); await look(page, 'payroll', '#main', [1366, 320]);
  for (const role of ['hr', 'accounts', 'owner']) { await as(page, baseURL!, role); await page.goto('/hr/payroll'); await page.waitForTimeout(1500); say(`payroll, ${role}`, { title: await page.getByRole('heading', { level: 1 }).allInnerTexts(), link: await main(page).getByRole('link', { name: /Pay approvals/ }).count() }); }
});

test('quick bill at 320 and 1366: names inside their cards, wrapped buttons whole', async ({ page }) => {
  await page.goto(`/sales/quick-bill?party=${ids.buyer}`); await expect(btn(page, 'Use the Counter customer instead')).toBeVisible({ timeout: 30_000 }); await from(page); await add(page, 'plain'); await add(page, 'delivery');
  const inside = async (name: string, card: string) => { const out = await page.evaluate((c) => { const bad: string[] = []; for (const f of document.querySelectorAll<HTMLElement>(c)) { const n = f.querySelector<HTMLElement>('.bill-name')!, q = f.getBoundingClientRect(), r = document.createRange(); r.selectNodeContents(n); const t = r.getBoundingClientRect(), x = f.querySelector('.bill-x')?.getBoundingClientRect(); if (t.top < q.top || t.bottom > q.bottom || t.right > q.right + 1) bad.push(`out: ${n.textContent}`); if (x && Math.min(x.right, t.right) - Math.max(x.left, t.left) > 1 && Math.min(x.bottom, t.bottom) - Math.max(x.top, t.top) > 1) bad.push(`on the cross: ${n.textContent}`); }
    for (const b of document.querySelectorAll<HTMLElement>('#main button, #main a.kit-button')) { if (!b.checkVisibility() || b.getBoundingClientRect().width < 3) continue; const r = document.createRange(); r.selectNodeContents(b); const t = r.getBoundingClientRect(), q = b.getBoundingClientRect(); if (t.height > 0 && b.matches('.kit-button') && (t.top < q.top - 1 || t.bottom > q.bottom + 1)) bad.push(`button text out: ${b.textContent}`); } return { bad, cards: document.querySelectorAll(c).length }; }, card); say(`${name}`, out); expect.soft(out.bad, name).toEqual([]); expect(out.cards).toBeGreaterThan(0); };
  for (const width of [1366, 320]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(250); await inside(`lines ${width}`, '.bill-line'); await shot(page, `quick-${width}`, true); } say('line names read', await page.locator('.bill-line').evaluateAll((l) => l.map((f) => f.querySelector('legend')?.textContent))); await expect(page.getByRole('group', { name: item('delivery').name })).toBeVisible();
  await main(page).getByLabel(/^From batch B2/).fill('1'); await btn(page, 'Go to payment').click(); await btn(page, 'Add cash').click(); await btn(page, 'Add UPI').click().catch(() => say('no Add UPI', true)); for (const width of [1366, 320]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(250); await inside(`payments ${width}`, '.bill-pay'); await shot(page, `payment-${width}`, true); } await expect(page.getByRole('group', { name: /^Payment 1: / })).toBeVisible(); await bothThemes(page);
});

test('booked units in two conditions: one condition starts ticked', async ({ page, browser, baseURL }) => {
  const made2 = await behind(browser, baseURL!, async (r) => { const o = await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: ids.buyer, businessDate: today, notes: null, lines: [{ itemId: item('scooter').id, qty: '3', rate: '100.00', discountPercent: '0' }] }); await call(r, 'post', `/sales/orders/${o.id}/confirm`, { id: o.id }); return { id: o.id, line: (await call<{ lines: { id: string }[] }>(r, 'get', `/sales/orders/${o.id}?input=${enc({ id: o.id })}`)).lines[0]!.id }; });
  await sql('update radcore.units set promised_to = $1, condition = case when serial_no = $2 then \'demo\' else condition end where item_id = $3', [made2.line, `S${CHASSIS[1]!}`, item('scooter').id], true);
  try { await page.goto(`/sales/deliveries/new?orderId=${made2.id}`); await page.getByLabel('Deliver from').selectOption({ label: STORE }).catch((e: unknown) => say('place', String(e).slice(0, 200))); const boxes = main(page).getByRole('checkbox', { name: new RegExp(`S${CHASSIS[0]!.slice(0, -1)}`) }); await expect(boxes.first()).toBeVisible({ timeout: 30_000 }); await page.waitForTimeout(800); const got = await boxes.evaluateAll((b) => b.map((e) => [(e.closest('label') ?? e.parentElement)?.textContent, (e as HTMLInputElement).checked, (e as HTMLInputElement).disabled])); say('units', got); expect(got.filter((g) => g[1])).toHaveLength(2); await look(page, 'units'); }
  finally { await sql('update radcore.units set promised_to = null, condition = \'new\' where item_id = $1', [item('scooter').id], true); }
});

test('a very long name on the walk-in choice and in a notice does not push the screen', async ({ page, browser, baseURL }) => {
  const long = `${LONG} ${'Kalyanasundaramvenkataraghavanenterprises'.repeat(2)} ${r6}`.slice(0, 190); const number = `98${String(Date.now()).slice(-8)}`, id = await behind(browser, baseURL!, async (r) => { let last = ''; for (const n of ['A', 'B']) last = (await call<{ id: string }>(r, 'post', '/parties', { name: `${n}${long}`, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: number, email: null, addressLine1: 'Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id; return last; });
  for (const [name, path] of [['long-party', `/admin/parties/${id}`], ['long-bill', `/sales/quick-bill?party=${id}`], ['long-walk-in', '/crm/walk-in']] as const) { await page.goto(path); await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 30_000 }); await page.waitForTimeout(800); if (name === 'long-walk-in') { await main(page).locator('[name="phone"]').fill(number); await page.keyboard.press('Tab'); await expect(main(page).locator('.kit-radio').filter({ hasText: 'Kalyanasundaram' }).first()).toBeVisible(); await page.waitForTimeout(1500); expect(new URL(page.url()).pathname, 'still on the walk-in page').toBe('/crm/walk-in'); say('walk-in', (await main(page).innerText()).slice(0, 400)); } await look(page, name, '#main', [390, 320]); }
});

test('quick bill with ten lines: the page is no longer than with one', async ({ page, browser, baseURL }) => {
  const u = r6.toUpperCase(), skus = Array.from({ length: 10 }, (_, i) => `TEN${i}-${u}`);
  const made10 = await behind(browser, baseURL!, async (r) => { const { id: categoryId } = await call<{ id: string }>(r, 'post', '/item-categories', { name: `Ten goods ${u}` }); const out: string[] = []; for (const [i, sku] of skus.entries()) out.push((await call<{ id: string }>(r, 'post', '/items', { sku, name: `Ten lines part ${i} ${u}`, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '30' })).id); return out; });
  for (const id of made10) await receive(id, ids.store, [{ no: 'B1', qty: '5' }]);
  await page.setViewportSize({ width: 1366, height: 768 }); await page.goto(`/sales/quick-bill?party=${ids.buyer}`); await expect(btn(page, 'Use the Counter customer instead')).toBeVisible({ timeout: 30_000 }); await from(page);
  // The tiles are filtered to one each time, so the page's height is the ticket's doing and nothing else's.
  const measure = async () => page.evaluate(() => { const side = document.querySelector('.bill-side')!.getBoundingClientRect(), body = document.querySelector<HTMLElement>('.bill-body')!; return { page: document.documentElement.scrollHeight, below: Math.round(document.documentElement.scrollHeight - (side.bottom + scrollY)), panel: Math.round(side.height), body: [body.clientHeight, body.scrollHeight], lines: document.querySelectorAll('.bill-line').length }; });
  const search = page.getByRole('searchbox', { name: 'Search or scan' }); let one: Awaited<ReturnType<typeof measure>> | null = null;
  for (const [i, sku] of skus.entries()) { await search.fill(sku); const tile = page.locator('.quick-tile').filter({ hasText: sku }); await tile.click(); await expect(page.locator('.bill-line')).toHaveCount(i + 1); await page.waitForTimeout(i === 0 ? 800 : 50); if (i === 0) { one = await measure(); say('one line', one); } }
  await page.waitForTimeout(800); const ten = await measure(); say('ten lines', ten); await page.evaluate(() => scrollTo(0, 0)); await shot(page, 'ten-lines-1366', true);
  expect(ten.body[1]!, 'the lines scroll inside the panel').toBeGreaterThan(ten.body[0]!); expect.soft(ten.page, 'the page grew with the lines').toBeLessThanOrEqual(one!.page + 1); expect.soft(ten.panel).toBeLessThanOrEqual(one!.panel + 1);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); expect.soft(wide).toBeLessThanOrEqual(0);
});

for (const kind of ['order', 'delivery'] as const) test(`a waiting ${kind} is edited, asked again and approved`, async ({ page, browser, baseURL }) => {
  const word = kind === 'order' ? 'Confirm' : 'Validate', list = kind === 'order' ? 'Order overrides' : 'Delivery overrides', api = `sales-${kind}-override`;
  const limit = (creditLimit: string) => behind(browser, baseURL!, (r) => call(r, 'put', `/parties/${ids.buyer}/credit`, { id: ids.buyer, creditDays: 30, creditLimit, reason: 'E2E: terms' }));
  const batch = await batchId(item('plain').id, 'B1');
  const id = await behind(browser, baseURL!, async (r) => kind === 'delivery' ? draftDelivery(r, [{ itemId: item('plain').id, qty: '2', batch }])
    : (await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: ids.buyer, businessDate: today, notes: null, lines: [{ itemId: item('plain').id, qty: '2', rate: '100.00', discountPercent: '0' }] })).id); await limit('1.00');
  const o = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }), owner = await o.newPage();
  try {
    const url = `/sales/${kind === 'order' ? 'orders' : 'deliveries'}/${id}`, head = page.locator('.page-head'), dialog = page.getByRole('dialog'), act = head.getByRole('button', { name: word, exact: true }), again = dialog.getByRole('button', { name: 'Ask for an override' });
    const tryIt = async () => { await act.click(); await dialog.getByRole('button', { name: word, exact: true }).click(); };
    const ask = async () => { await tryIt(); await expect(again).toBeVisible(); await again.click(); await expect(dialog).toHaveCount(0); };
    // While it waits an order takes Confirm away and says so; a delivery keeps Validate and says so in its dialog.
    const waits = async (when: string) => { if (kind === 'order') { await expect(main(page).getByText(/^An override has been asked for/)).toBeVisible(); await expect(act).toHaveCount(0); } else { await tryIt(); await expect(dialog.getByText(/^An override has been asked for/)).toBeVisible(); await expect(again).toHaveCount(0); await dialog.getByRole('button', { name: 'Cancel' }).first().click(); await expect(dialog).toHaveCount(0); } say(`${kind} waits, ${when}`, (await head.innerText()).split('\n')); };
    await page.goto(url); await ask(); await waits('first request');
    await owner.goto('/approvals'); const row = owner.getByRole('table', { name: list }).getByRole('button', { name: /^Review: / }); await expect(row.first()).toBeVisible({ timeout: 30_000 }); say(`${kind} requests`, await row.evaluateAll((b) => b.map((e) => e.getAttribute('aria-label'))));
    const asked = (await call<{ items: { id: string; recordId: string }[] }>(o.request, 'get', `/approvals/${api}?input=${enc({ filter: {}, limit: 100 })}`)).items.find((p) => p.recordId === id)!.id, old = (await call<{ versionHash: string }>(o.request, 'get', `/approvals/${api}/${asked}?input=${enc({ id: asked })}`)).versionHash;
    await head.getByRole('link', { name: /Edit/ }).click(); await expect(page).toHaveURL(new RegExp(`${url}/edit$`)); const qty = main(page).locator('[name="lines.0.qty"]'); await expect(qty).toHaveValue('2'); const to = kind === 'order' ? '3' : '1'; await qty.fill(to);
    if (kind === 'delivery') { const from1 = main(page).getByLabel(/batch B1/i).first(); if (await from1.count() > 0) await from1.fill(to); else say('no batch box', true); } await btn(page, kind === 'order' ? 'Save the order' : 'Save the delivery').click(); await expect(page).toHaveURL(new RegExp(`${url}$`)); await expect(act).toBeVisible();
    await expect(main(page).getByText(/^An override (has been asked for|was approved)/)).toHaveCount(0); say(`${kind} after the edit`, (await head.innerText()).split('\n')); await look(page, `edited-${kind}`, '#main', [1366, 320]); await page.setViewportSize({ width: 1366, height: 800 });
    // What was asked before the edit can't be approved.
    const stale = await o.request.post(`/api/approvals/${api}/${asked}/decision`, { headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL!).origin }, data: { id: asked, decision: 'approve', versionHash: old } }); say(`${kind} old request approved`, [stale.status(), (await stale.text()).slice(0, 200)]); expect(stale.ok()).toBe(false);
    await ask(); await waits('asked again');
    await owner.goto('/approvals'); await expect(row.first()).toBeVisible({ timeout: 30_000 }); say(`${kind} requests after asking again`, await row.evaluateAll((b) => b.map((e) => e.getAttribute('aria-label')))); await expect(row).toHaveCount(1); await row.click();
    const panel = owner.locator('.approvals-panel'), yes = panel.getByRole('button', { name: /^Approve/ }); await expect(yes).toBeVisible(); say(`${kind} review`, (await panel.innerText()).slice(0, 700)); await yes.click(); const sure = owner.getByRole('dialog').getByRole('button', { name: /^Approve/ }); await sure.click({ timeout: 4000 }).catch(() => say('no second question', true)); await expect(row).toHaveCount(0);
    await page.reload(); await expect(act).toBeVisible({ timeout: 30_000 }); if (kind === 'order') await expect(main(page).getByText('An override was approved. Confirm the order now.')).toBeVisible();
    await tryIt(); await expect(dialog).toHaveCount(0); await expect(page.getByRole('heading', { level: 1 })).toContainText(kind === 'order' ? /SO\// : /DC\//); say(`${kind} done`, (await head.innerText()).split('\n')); await bothThemes(page);
  } finally { await o.close(); await limit('1000000.00'); }
});

for (const kind of ['order', 'delivery'] as const) test(`a waiting draft ${kind} still opens when its GST can't be worked out`, async ({ page, browser, baseURL }) => {
  const limit = (creditLimit: string) => behind(browser, baseURL!, (r) => call(r, 'put', `/parties/${ids.buyer}/credit`, { id: ids.buyer, creditDays: 30, creditLimit, reason: 'E2E: terms' }));
  // A priced item, so nothing but the credit limit stands in the way; its HSN is put back at the end.
  const made = item('free').id, batch = await batchId(made, 'B1');
  const id = await behind(browser, baseURL!, async (r) => kind === 'delivery' ? draftDelivery(r, [{ itemId: made, qty: '2', batch }]) : (await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: ids.buyer, businessDate: today, notes: null, lines: [{ itemId: made, qty: '2', rate: '100.00', discountPercent: '0' }] })).id); await limit('1.00');
  try {
    await behind(browser, baseURL!, (r) => call(r, 'post', `/sales/${kind === 'order' ? 'orders' : 'deliveries'}/${id}/override`, { id }));
    // Its HSN has no rate any more.
    await sql('update radcore.items set hsn = $2 where id = $1', [made, '8714'], true); say('rates for it', await sql('select count(*)::int n from radcore.gst_rates where hsn = $1', ['8714']).catch((e: unknown) => String(e).slice(0, 120)));
    await page.goto(`/sales/${kind === 'order' ? 'orders' : 'deliveries'}/${id}`); await expect(page.getByRole('heading', { level: 1, name: kind === 'order' ? 'Draft order' : 'Draft delivery' })).toBeVisible({ timeout: 30_000 }); await page.waitForTimeout(800); say(`${kind} without a rate`, (await main(page).innerText()).slice(0, 700)); await look(page, `no-gst-${kind}`, '#main', [1366, 320]);
  } finally { await sql('update radcore.items set hsn = $2 where id = $1', [made, '4901'], true); await limit('1000000.00'); }
});

test('a waiting draft order and a held bill without a GST rate are on their lists', async ({ page, browser, baseURL }) => {
  const made = item('free').id, batch = await batchId(made, 'B1'), limit = (r: Parameters<Parameters<typeof behind>[2]>[0], creditLimit: string) => call(r, 'put', `/parties/${ids.buyer}/credit`, { id: ids.buyer, creditDays: 30, creditLimit, reason: 'E2E: terms' });
  const line = { itemId: made, qty: '2', rate: '100.00', discountPercent: '0' };
  const drafts = await behind(browser, baseURL!, async (r) => {
    const o = await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: ids.buyer, businessDate: today, notes: null, lines: [line] }); await limit(r, '1.00'); await call(r, 'post', `/sales/orders/${o.id}/override`, { id: o.id });
    const p = await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: ids.buyer, businessDate: today, notes: null, lines: [{ ...line, itemId: item('plain').id }] }); await call(r, 'post', `/sales/orders/${p.id}/override`, { id: p.id });
    const h = await call<{ orderId: string }>(r, 'post', '/sales/quick-bills/hold', { partyId: ids.buyer, businessDate: today, locationId: ids.store, notes: null, lines: [{ ...line, batches: [{ batchId: batch, qty: '2' }], serials: [] }], payments: [] }); return [o.id, h.orderId, p.id];
  });
  try {
    await sql('update radcore.items set hsn = $2 where id = $1', [made, '8714'], true);
    // The held bills list, on the quick bill page.
    await page.goto('/sales/quick-bill'); const list = page.getByRole('table', { name: 'Held bills' }).or(page.locator('section[aria-labelledby="held-title"]')).last(); await expect(list.getByRole('row').filter({ hasText: BUYER })).toHaveCount(1, { timeout: 30_000 }); say('held list', (await list.innerText()).slice(0, 400)); await expect(list).toContainText(/waiting/i); await list.scrollIntoViewIfNeeded(); await shot(page, 'no-gst-held');
    // Approvals, as the one who decides: the two are left out, the order beside them is there and opens; nothing fails.
    await as(page, baseURL!, 'owner'); await page.goto('/approvals'); const waiting = main(page).getByRole('row').filter({ hasText: BUYER }); await expect(waiting).toHaveCount(1, { timeout: 30_000 }); await expect(main(page).getByRole('alert')).toHaveCount(0); say('approvals, two left out', (await main(page).innerText()).slice(0, 500)); await shot(page, 'no-gst-approvals');
    await waiting.getByRole('button', { name: /^Review/ }).click(); await expect(page.locator('.approvals-panel')).toContainText(item('plain').name, { timeout: 15_000 });
    await page.goto('/'); await expect(main(page)).toBeVisible(); await page.waitForTimeout(2500); say('home', (await page.locator('body').innerText()).slice(0, 500));
    // Once it has a rate again, both are back and open.
    await sql('update radcore.items set hsn = $2 where id = $1', [made, '4901'], true); await page.goto('/approvals'); await expect(waiting).toHaveCount(3, { timeout: 30_000 }); say('approvals, rate back', await waiting.allInnerTexts()); await shot(page, 'gst-back-approvals');
  } finally { await sql('update radcore.items set hsn = $2 where id = $1', [made, '4901'], true); await behind(browser, baseURL!, async (r) => { await limit(r, '1000000.00'); for (const id of drafts) await call(r, 'delete', `/sales/orders/${id}`, { id }); }); }
});
