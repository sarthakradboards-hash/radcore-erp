// Test round only, never merged (RAD-278, the last joined PR): payroll's gates before Prepare, a refused small payment, an order's bookings, a receipt's bills, the journal's moment, a booking whose unit came back damaged. Made-up data.
import { randomUUID, randomInt } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { postUnitEvents } from '@radcore/lib-stock';
import pg from 'pg';
import { monthText } from '../apps/web/lib/month.ts';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { SOURCE_TABLE } from '../tools/stock-posting.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, call, enc, main, narrow, seedSales, sql, today } from './o1334help.ts';
import { apiSignIn, lastMonth, seedBooksOpen, seedOwnScope, seedPaidEmployee, seedPayrollReset, seedPerson, seedReadyFile, seedRole, seedSetting, seedStatutoryConfirmed } from './people.ts';
import { receiveStock } from './seed-stock.ts';
test.use({ actionTimeout: 20_000 }); test.describe.configure({ mode: 'default', timeout: 300_000 });
const N = (what: string, v: unknown) => console.log(`V1359 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT']}`;
const get = <T,>(api: APIRequestContext, path: string, id: string) => call<T>(api, 'get', `${path}/${id}?input=${enc({ id })}`);
const be = async (page: Page, api: APIRequestContext) => { await page.context().clearCookies(); await page.context().addCookies((await api.storageState()).cookies); };
const fact = (page: Page, term: string | RegExp) => main(page).locator('dt', { hasText: term }).locator('xpath=following-sibling::dd[1]');
const line = (itemId: string, rate: string) => ({ itemId, qty: '1', rate, discountPercent: '0' });
const hrefs = (page: Page, start: string) => main(page).locator(`a[href^="${start}"]`).evaluateAll((l) => l.map((a) => [(a.textContent ?? '').trim(), a.getAttribute('href')]));
const settled = async (page: Page, path: string) => { await page.goto(path); await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible(); await page.waitForTimeout(2000); };
type Order = { number: string; lines: { id: string; itemId: string }[] };
type Made = { id: string; number: string };
let s: Awaited<ReturnType<typeof seedSales>>, r: APIRequestContext, o: APIRequestContext, admin: { id: string }, vehicle = '', batch = '', rejects = '', cash = '', key = '', serials: string[] = [];

/** Marks a unit damaged where it stands, through the real stock engine, as receiveStock does. */
async function damage(serialNo: string) {
  const app = new pg.Pool({ connectionString: process.env['E2E_DATABASE_URL']!, max: 1 });
  try {
    await runInTransaction(createDatabase(app), { readOnly: false, isolation: 'read committed' }, { kind: 'system', name: 'e2e-seed-stock', permissions: [] }, randomUUID(),
      (ctx) => postUnitEvents(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: today, changes: [{ kind: 'condition_changed', itemId: vehicle, serialNo, condition: 'damaged' }] }));
  } finally { await app.end(); }
}
/** A confirmed order of `n` vehicles, by the owner's approval where a check asks for one. */
async function vehicles(n: number): Promise<Order & { id: string }> {
  const { id } = await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: s.otherId, businessDate: today, notes: null, lines: Array.from({ length: n }, () => line(vehicle, '30000.00')) });
  const press = () => r.post(`/api/sales/orders/${id}/confirm`, { data: { id }, headers: { 'idempotency-key': randomUUID(), origin } });
  if (!(await press()).ok()) {
    await call(r, 'post', `/sales/orders/${id}/override`, { id });
    const ask = (await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/sales-order-override?input=${enc({ filter: {}, limit: 100 })}`)).items.find((p) => p.recordId === id)!.id;
    const { versionHash } = await get<{ versionHash: string }>(o, '/approvals/sales-order-override', ask);
    await call(o, 'post', `/approvals/sales-order-override/${ask}/decision`, { id: ask, decision: 'approve', versionHash });
    const again = await press(); expect(again.ok(), await again.text()).toBe(true);
  }
  return { id, ...(await get<Order>(r, '/sales/orders', id)) };
}
const book = (orderLineId: string, serialNo: string, amount: string) => call<Made>(r, 'post', '/sales/bookings', { orderLineId, serialNo, advance: { amount, accountId: cash, businessDate: today } });
/** Delivers a unit and takes it back damaged, into a rejects place. */
async function outAndBack(order: { id: string; lines: { id: string }[] }, serialNo: string) {
  const goods = { qty: '1', batches: [{ batchId: batch, qty: '1' }], serials: [serialNo] };
  const dn = (await call<{ id: string }>(r, 'post', '/sales/deliveries', { orderId: order.id, locationId: s.locationId, businessDate: today, notes: null, lines: [{ orderLineId: order.lines[0]!.id, ...goods }] })).id;
  await call(r, 'post', `/sales/deliveries/${dn}/post`, { id: dn });
  const out = (await get<{ lines: { id: string }[] }>(r, '/sales/deliveries', dn)).lines[0]!.id;
  const back = (await call<{ id: string }>(r, 'post', '/sales/delivery-returns', { deliveryId: dn, locationId: rejects, businessDate: today, reason: 'E2E: bent', notes: null, lines: [{ deliveryLineId: out, ...goods, conditions: [{ serialNo, condition: 'damaged' }] }] })).id;
  await call(r, 'post', `/sales/delivery-returns/${back}/post`, { id: back });
}

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000); s = await seedSales(browser, baseURL!); const { u } = s; key = u.toLowerCase().replace(/\d/g, (d) => 'ghijklmnop'[Number(d)]!);
  const who = await seedPerson('admin', { name: 'E2E Anantharamakrishnan Venkatasubramanian' }); admin = who; r = await apiSignIn(baseURL!, who.email); o = await apiSignIn(baseURL!, (await seedPerson('owner')).email);
  await call(r, 'put', '/gst/rates', { hsn: '8711', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
  const { id: categoryId } = await call<{ id: string }>(r, 'post', '/item-categories', { name: `Zz last ${u}` });
  vehicle = (await call<{ id: string }>(r, 'post', '/items', { sku: `LT-${u}`, name: `Last scooter ${u}`, categoryId, hsn: '8711', unit: 'NOS', barcode: null, serialised: true, hasChassis: true, purchasePrice: '20000' })).id;
  rejects = (await call<{ id: string }>(r, 'post', '/stock/locations', { code: `LR-${u}`, name: `Last rejects ${u}`, kind: 'rejected' })).id;
  const chassis = [1, 2, 3, 4].map((n) => `MB4${u}${n}`); serials = chassis.map((c) => `S${c}`);
  batch = (await receiveStock([{ itemId: vehicle, qty: '4', rate: '20000', units: chassis.map((c) => ({ serialNo: `S${c}`, chassisNo: c })) }], s.locationId, today))[vehicle]!;
  cash = (await call<{ items: { id: string; cash: boolean }[] }>(r, 'get', `/money-accounts?input=${enc({})}`)).items.find((m) => m.cash)!.id;
});

test('payroll gates: both real gates said before Prepare, links by role, gone once put right; then the refusals on paying', async ({ page, baseURL, browserName, pageProblems }) => {
  const MONTH = lastMonth(), SAID = monthText(MONTH); await seedPayrollReset(MONTH); await seedBooksOpen(MONTH);
  const one = await seedPaidEmployee(await seedPerson('stores', { name: `Gate One ${s.u}` }), '31000.00', MONTH), two = await seedPaidEmployee(await seedPerson('stores', { name: `Gate Two ${s.u}` }), '15500.00', MONTH);
  await seedSetting('hr.rules_confirmed', false); await sql('update radcore.pf_rates set confirmed = false'); await sql('update radcore.esic_rates set confirmed = false'); await sql('update radcore.employees set work_state = null where id = $1', [two]);
  const person = async (role: string) => apiSignIn(baseURL!, (await seedPerson(role)).email), hr = await person('hr'), accounts = await person('accounts'), payer = await person('admin');
  const gate = (words: string) => main(page).getByRole('status').filter({ hasText: words }), RULES = 'The pay rules haven’t been confirmed', RATES = 'Missing or not confirmed:', STATE = 'No work state';
  const held = async (role: string) => (await sql('select permission from radcore.role_grants where role = $1', [role])).map((x) => String(x['permission']));
  const hrMay = await held('hr'); N('hr may', hrMay.filter((p) => /^(settings|payroll|pay|employees):/.test(p)));
  for (const [who, api, settings, rates] of [['admin', r, true, true], ['hr', hr, hrMay.includes('settings:read'), hrMay.includes('payroll:setup')]] as const) {
    await be(page, api); await page.goto('/hr/payroll'); await expect(gate(RULES), who).toBeVisible(); await expect(gate(RATES)).toContainText('PF rates'); await expect(gate(RATES)).toContainText('ESIC rates'); await expect(gate(RATES)).not.toContainText('work state'); await expect(gate(STATE)).toContainText(`Gate Two ${s.u}`); await expect(gate(STATE)).not.toContainText(`Gate One ${s.u}`);
    N(`${who} reads`, await main(page).getByRole('status').allInnerTexts());
    await expect(gate(RULES).getByRole('link', { name: 'Open settings' })).toHaveCount(settings ? 1 : 0); await expect(gate(RATES).getByRole('link', { name: 'Open the rates' })).toHaveCount(rates ? 1 : 0); await expect(gate(STATE).getByRole('link')).toHaveAttribute('href', `/hr/employees/${two}`);
    const bottom = (await gate(STATE).boundingBox())!; expect(bottom.y + bottom.height, 'above Prepare').toBeLessThanOrEqual((await btn(page, 'Prepare the month').boundingBox())!.y); await narrow(page);
    if (who === 'admin' && browserName === 'chromium') await test.info().attach('gates', { body: await page.screenshot({ fullPage: true, animations: 'disabled' }), contentType: 'image/png' });
  }
  // Each link the reader has opens: nobody is sent to a page that refuses them.
  for (const [who, api] of [['hr', hr], ['admin', r]] as const) {
    await be(page, api); await page.goto('/hr/payroll'); await expect(gate(STATE)).toBeVisible();
    for (const href of await main(page).getByRole('status').getByRole('link').evaluateAll((l) => l.map((a) => a.getAttribute('href')!))) { await settled(page, href); N(`${who} opens ${href.replace(/[0-9a-f-]{36}/, ':id')}`, (await main(page).innerText()).replaceAll('\n', ' | ').slice(0, 160)); await expect(main(page)).not.toContainText(/isn’t allowed|not allowed/); }
  }
  // Accounts neither sees pay nor prepares: no gate is said, and none is asked for.
  const asked: string[] = []; page.on('request', (q) => { if (q.url().includes('/payroll/checks')) asked.push(q.url()); });
  await be(page, accounts); await settled(page, '/hr/payroll'); expect(asked).toEqual([]); await expect(gate(RULES)).toHaveCount(0); N('accounts on payroll', (await main(page).innerText()).replaceAll('\n', ' | ').slice(0, 300));
  // A month half typed asks nothing of the server and breaks nothing (Firefox's box is plain text).
  await be(page, r); await page.goto('/hr/payroll'); await expect(gate(RULES)).toBeVisible(); if (browserName === 'firefox') { const n = asked.length; await page.getByLabel('Month', { exact: true }).fill('2026-1'); await page.waitForTimeout(1000); expect(asked.length).toBe(n); }
  expect(pageProblems.splice(0), 'nothing refused so far').toEqual([]);
  await seedSetting('hr.rules_confirmed', true); await seedStatutoryConfirmed(); await page.goto('/hr/payroll'); await expect(main(page).getByRole('table', { name: 'Payroll months' })).toBeVisible(); await page.waitForTimeout(1500); await expect(main(page).getByText(/can’t be approved|can be approved/)).toHaveCount(0);
  await page.getByLabel('Month', { exact: true }).fill(MONTH); await btn(page, 'Prepare the month').click(); await expect(main(page).getByRole('table', { name: `Payslips for ${SAID}` }).getByRole('row', { name: new RegExp(`Gate Two ${s.u}`) })).toBeVisible();
  const waiting = await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/payroll-month?input=${enc({ filter: {}, limit: 100 })}`), ask = waiting.items[0]!; const { versionHash } = await get<{ versionHash: string }>(o, '/approvals/payroll-month', ask.id);
  await call(o, 'post', `/approvals/payroll-month/${ask.id}/decision`, { id: ask.id, decision: 'approve', versionHash }); const month = ask.recordId;
  await sql('update radcore.pf_rates set confirmed = false'); await settled(page, '/hr/payroll'); await expect(main(page).getByText('can’t be approved yet'), 'an approved month has nothing left to approve').toHaveCount(0); await seedStatutoryConfirmed();
  // Paying: the one who prepared it, then someone who may pay but not see pay.
  const pay = async (api: APIRequestContext) => { await be(page, api); await page.goto('/hr/payroll-payments'); await main(page).getByRole('button', { name: `Pay what’s left for ${SAID}` }).click(); const box = page.getByRole('dialog'); await box.getByLabel('Pay from').selectOption({ label: 'Cash' }); return box; };
  const refused = async (api: APIRequestContext, says: string, count: string) => {
    const box = await pay(api); await expect(box).toContainText(count); await box.getByRole('button', { name: 'Pay what’s left' }).click(); await expect(box).toContainText(says); N('refused payment reads', (await box.innerText()).replaceAll('\n', ' | ')); await narrow(page);
    expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: POST .*\/api\/payroll\/months\/[^/]+\/payments$/)]);
  };
  const SMALL = 'Someone who may both pay payroll and see pay can record a smaller one.';
  await refused(r, 'You prepared or approved this month, so someone else pays it: anyone whose role may pay payroll and who did neither.', '2 payslips, '); await refused(accounts, SMALL, '2 payslips, ');
  const slips = (await get<{ payslips: { id: string; employeeId: string }[] }>(payer, '/payroll/months', month)).payslips; await call(payer, 'post', `/payroll/months/${month}/payments`, { id: month, accountId: cash, payslipIds: [slips.find((x) => x.employeeId === one)!.id] });
  await refused(accounts, SMALL, '1 payslip, ');
  const box = await pay(payer); await box.getByRole('button', { name: 'Pay what’s left' }).click(); await expect(main(page).getByRole('table', { name: 'Payroll months' }).getByRole('row', { name: new RegExp(`${SAID}.*Paid`) })).toBeVisible();
  await be(page, hr); await settled(page, '/hr/payroll-payments'); await expect(main(page)).toContainText('Someone whose role may pay payroll does it; an admin sets that on the Roles screen.'); await expectAccessible(page);
});

test('an order shows its bookings with their advance, and nothing of them to someone without bookings', async ({ page, baseURL }) => {
  const order = await vehicles(2); await be(page, r); await settled(page, `/sales/orders/${order.id}`); expect(await hrefs(page, '/sales/bookings/'), 'no booking yet').toEqual([['Book a unit', `/sales/bookings/new?orderId=${order.id}`]]); await expect(main(page).getByText('Advance on booking')).toHaveCount(0);
  const a = await book(order.lines[0]!.id, serials[0]!, '5000.50'), b = await book(order.lines[1]!.id, serials[1]!, '1000.00'); await call(r, 'post', `/sales/bookings/${a.id}/advance`, { id: a.id, amount: '250.00', accountId: cash, businessDate: today });
  await page.goto(`/sales/orders/${order.id}`); await expect(fact(page, `Advance on booking ${a.number}`)).toHaveText('₹5,250.50'); await expect(fact(page, `Advance on booking ${b.number}`)).toHaveText('₹1,000.00');
  for (const x of [a, b]) await expect(main(page).getByRole('link', { name: `Booking ${x.number}`, exact: true })).toHaveAttribute('href', `/sales/bookings/${x.id}`);
  await narrow(page); if (test.info().project.name === 'chromium') await test.info().attach('order', { body: await page.screenshot({ fullPage: true, animations: 'disabled' }), contentType: 'image/png' });
  await main(page).getByRole('link', { name: `Booking ${a.number}`, exact: true }).click(); await expect(page).toHaveURL(new RegExp(`/sales/bookings/${a.id}$`)); await expect(fact(page, 'Advance taken')).toHaveText('₹5,250.50');
  await call(r, 'post', `/sales/bookings/${b.id}/cancel`, { id: b.id, businessDate: today, reason: 'E2E: changed mind' }); await settled(page, `/sales/orders/${order.id}`); await expect(fact(page, `Advance on booking ${a.number}`)).toBeVisible(); await expect(main(page).getByText(`Advance on booking ${b.number}`)).toHaveCount(0); N('links after one booking is cancelled', await hrefs(page, '/sales/bookings/'));
  // Without bookings, and with only one's own: nothing is shown, and without the key nothing is asked for either.
  await seedRole(`nobook_${key}`, 'E2E sees sales only', ['session:read', 'sales:read']); await seedRole(`ownbook_${key}`, 'E2E sees own bookings', ['session:read', 'sales:read', 'bookings:read']); await seedOwnScope(`ownbook_${key}`, 'bookings:read');
  for (const role of ['nobook', 'ownbook']) {
    const api = await apiSignIn(baseURL!, (await seedPerson(`${role}_${key}`)).email), asked: string[] = []; const hear = (q: { url(): string }) => { if (/\/api\/sales\/bookings/.test(q.url())) asked.push(q.url()); }; page.on('request', hear); await be(page, api); await settled(page, `/sales/orders/${order.id}`); await expect(main(page).getByText(s.OTHER).first()).toBeVisible();
    expect(await hrefs(page, '/sales/bookings')).toEqual([]); await expect(main(page).getByText(/Advance on booking/)).toHaveCount(0); expect(await page.evaluate((n) => document.documentElement.outerHTML.includes(n), a.number), role).toBe(false); if (role === 'nobook') expect(asked).toEqual([]); page.off('request', hear);
    const raw = await api.get(`/api/sales/bookings?input=${enc({ filter: { orderId: order.id }, limit: 10 })}`); N(`${role} asks the server`, [raw.status(), (await raw.text()).slice(0, 80)]); if (role === 'nobook') expect(raw.status()).toBe(403); else expect(((await raw.json()) as { items: unknown[] }).items).toEqual([]);
  }
});

test('a goods receipt links to its bills, and only for someone who may see them', async ({ page, baseURL }) => {
  const pan14 = `27AAACE${randomInt(1000, 9999)}F1Z`, gstin = pan14 + gstinCheckChar(pan14);
  const sup = (await call<{ id: string }>(r, 'post', '/parties', { name: `Last supplier ${s.u}`, kinds: ['supplier'], gstin, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
  const po = (await call<{ id: string }>(r, 'post', '/purchasing/orders', { supplierId: sup, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId: s.itemId, qty: '10.000', rate: '1000.00' }] })).id;
  const asked = await call<{ approvalId: string | null; versionHash: string | null }>(r, 'post', `/purchasing/orders/${po}/place`, {}); if (asked.approvalId !== null) await call(o, 'post', `/approvals/purchase-order/${asked.approvalId}/decision`, { id: asked.approvalId, decision: 'approve', versionHash: asked.versionHash });
  const poLine = (await call<{ lines: { id: string }[] }>(r, 'get', `/purchasing/orders/${po}`)).lines[0]!.id, stores = await apiSignIn(baseURL!, (await seedPerson('stores')).email);
  const receive = async () => { const id = (await call<{ id: string }>(r, 'post', '/purchasing/receipts', { orderId: po, businessDate: today, locationId: s.locationId, rejectsLocationId: rejects, supplierRef: null, notes: null, lines: [{ orderLineId: poLine, received: '4.000' }] })).id, lineId = (await call<{ lines: { id: string }[] }>(r, 'get', `/purchasing/receipts/${id}`)).lines[0]!.id; await call(stores, 'post', `/purchasing/receipts/${id}/post`, { lines: [{ lineId, batches: [{ batchNo: null, accepted: '4.000', rejected: '0.000' }], rejectReason: null, serials: [] }] }); return { id, lineId }; };
  const mine = await receive(), other = await receive();
  const bill = async (receiptLineId: string) => (await call<{ id: string }>(r, 'post', '/purchasing/bills', { supplierId: sup, businessDate: today, supplierInvoiceNumber: `L-${randomUUID().slice(0, 6)}`, supplierInvoiceDate: today, supplierGstin: gstin, statedTotal: '1050.00', fileId: await seedReadyFile('purchase_bill'), notes: null, lines: [{ kind: 'goods', poLineId: poLine, receiptLineId, qty: '1.000', rate: '1000.00' }] })).id;
  const shown = async () => { await settled(page, `/purchases/receipts/${mine.id}`); return (await hrefs(page, '/purchases/bills/')).filter(([, h]) => !h!.includes('/new')).sort(); };
  await be(page, r); expect(await shown(), 'not billed yet').toEqual([]); const first = await bill(mine.lineId); await bill(other.lineId); expect(await shown()).toEqual([['Draft supplier bill', `/purchases/bills/${first}`]]);
  await call(r, 'post', `/purchasing/bills/${first}/post`, {}); const { number } = await get<{ number: string }>(r, '/purchasing/bills', first); const second = await bill(mine.lineId);
  expect(await shown()).toEqual([['Draft supplier bill', `/purchases/bills/${second}`], [`Supplier bill ${number}`, `/purchases/bills/${first}`]]); await narrow(page);
  await main(page).getByRole('link', { name: `Supplier bill ${number}`, exact: true }).click(); await expect(page).toHaveURL(new RegExp(`/purchases/bills/${first}$`)); await expect(main(page).getByRole('heading', { level: 1 })).toContainText(number);
  // Someone who sees only their own purchasing papers: the receipt is theirs, the bills are not.
  await seedRole(`ownbuy_${key}`, 'E2E sees own purchases', ['session:read', 'purchasing:read']); await seedOwnScope(`ownbuy_${key}`, 'purchasing:read'); const own = await seedPerson(`ownbuy_${key}`); await sql('update radcore.goods_receipts set created_by = replace(created_by, $2, $3) where id = $1', [mine.id, admin.id, own.id], true);
  await be(page, await apiSignIn(baseURL!, own.email)); expect(await shown(), 'own papers only').toEqual([]); await expect(main(page).getByText('supplier bill')).toHaveCount(0); N('own-papers page', (await main(page).innerText()).replaceAll('\n', ' | ').slice(0, 300));
  await be(page, r); await call(r, 'post', `/purchasing/bills/${first}/cancel`, { id: first, businessDate: today, reason: 'E2E: wrong bill' }); N('after the bill is cancelled', await shown());
});

test('the journal’s moment stays on one line', async ({ page }) => {
  const { items } = await call<{ items: { id: string; postedBy: unknown }[] }>(r, 'get', `/journal?input=${enc({ filter: {}, limit: 50 })}`), long = items.find((e) => JSON.stringify(e.postedBy).includes('Venkatasubramanian')) ?? items[0]!, system = items.find((e) => JSON.stringify(e.postedBy).includes('system'));
  await be(page, r);
  for (const [who, entry] of [['a long name', long], ['the system', system]] as const) for (const width of [390, 360, 320]) {
    if (entry === undefined) { N(who, 'no such entry'); continue; } await page.setViewportSize({ width, height: 740 }); await page.goto(`/accounts/journal/${entry.id}`); const moment = main(page).locator('dd .kit-whole').first(); await expect(moment).toBeVisible();
    const seen = await moment.evaluate((e) => ({ text: e.textContent, rows: e.getClientRects().length, right: Math.round(e.getBoundingClientRect().right), wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, all: e.parentElement?.textContent })); if (width === 320) N(who, seen); expect(seen.rows, `${who} ${width}`).toBe(1); expect(seen.right).toBeLessThanOrEqual(width); expect(seen.wide).toBeLessThanOrEqual(0);
  }
  await expectAccessible(page);
});

test('a booking whose unit came back damaged isn’t called booked as damaged; one booked damaged is', async ({ page }) => {
  const WORDS = 'Booked as a damaged unit.'; await be(page, r);
  const order = await vehicles(1), whole = await book(order.lines[0]!.id, serials[2]!, '2000.00'); await outAndBack(order, serials[2]!);
  await page.goto(`/sales/bookings/${whole.id}`); await expect(main(page).getByText(`Its unit ${serials[2]!} came back and isn’t held.`)).toBeVisible(); await expect(main(page).getByText(WORDS)).toHaveCount(0); await expect(main(page).getByText('Held for this customer')).toHaveCount(0); await narrow(page);
  await page.goto(`/sales/orders/${order.id}`); await expect(fact(page, `Advance on booking ${whole.number}`)).toHaveText('₹2,000.00');
  // Booked damaged, where the setting allows it: said while it is held.
  await seedSetting('stock.sell_damaged_units', true); await damage(serials[3]!); const next = await vehicles(1), bent = await book(next.lines[0]!.id, serials[3]!, '1500.00');
  await page.goto(`/sales/bookings/${bent.id}`); await expect(main(page).getByText(WORDS)).toBeVisible(); await expect(main(page).getByText('Held for this customer')).toBeVisible();
  // Cancelled after its unit came back damaged: it was booked whole, so it still isn't.
  await call(r, 'post', `/sales/bookings/${whole.id}/cancel`, { id: whole.id, businessDate: today, reason: 'E2E: unit came back' }); await settled(page, `/sales/bookings/${whole.id}`); N('cancelled after a damaged return', (await main(page).innerText()).replaceAll('\n', ' | ')); await expect.soft(main(page).getByText(WORDS), 'cancelled, booked whole').toHaveCount(0);
});
