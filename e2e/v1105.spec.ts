// Test round only, never merged (radcore-erp#1105 and #1111): a booking's advance on its invoice, and a refund's own page. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { formatMoney, indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { as, btn, call, enc, main, narrow, sql, today } from './o3.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 240_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), letters = [...u].map((c) => String.fromCharCode(97 + (c.charCodeAt(0) % 26))).join('');
const yesterday = indiaDate(new Date(Date.now() - 86_400_000));
const say = (what: string, v: unknown) => console.log(`O1105 ${what} => ${JSON.stringify(v)}`);
let r: APIRequestContext, o: APIRequestContext, placeId = '', itemId = '', batchId = '', buyer = '', bank = '', cash = '', n = 0;
const serial = (i: number) => `BK${u}${String(i).padStart(4, '0')}`;
const TOTAL = '84000.00'; // 80,000.00 and 5% GST

test.beforeAll(async ({ baseURL }) => {
  test.setTimeout(240_000);
  r = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `B setup ${u}` })).email); o = await apiSignIn(baseURL!, (await seedPerson('owner', { name: `B owner ${u}` })).email);
  await openYearFor(today); await openYearFor(yesterday);
  await call(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
  const categoryId = (await call<{ id: string }>(r, 'post', '/item-categories', { name: `B goods ${u}` })).id;
  placeId = (await call<{ id: string }>(r, 'post', '/stock/locations', { code: `B-${u}`, name: `B store ${u}`, kind: 'store' })).id;
  itemId = (await call<{ id: string }>(r, 'post', '/items', { sku: `BK-${u}`, name: `B scooter ${u}`, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: true, hasChassis: false, purchasePrice: '1' })).id;
  batchId = (await receiveStock([{ itemId, qty: '30', rate: '1', units: Array.from({ length: 30 }, (_, i) => ({ serialNo: serial(i + 1) }) as { serialNo: string; chassisNo: string }) }], placeId, yesterday))[itemId]!;
  const list = await call<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `B list ${u}`, taxInclusive: false });
  await call(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId, rate: '80000.00' }] }); await call(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
  const id = (await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/price-list?input=${enc({ filter: {}, limit: 100 })}`)).items.find((p) => p.recordId === list.draftId)!.id;
  const { versionHash } = await call<{ versionHash: string }>(o, 'get', `/approvals/price-list/${id}?input=${enc({ id })}`); await call(o, 'post', `/approvals/price-list/${id}/decision`, { id, decision: 'approve', versionHash });
  await sql('update radcore.price_list_versions set in_force_from = $2 where id = $1', [list.draftId, '2026-04-01'], true);
  buyer = (await call<{ id: string }>(r, 'post', '/parties', { name: `B buyer ${u}`, kinds: ['customer', 'dealer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: `${u} Estate`, addressLine2: null, city: 'Pune', pincode: '411001' })).id;
  await call(r, 'put', `/parties/${buyer}/credit`, { id: buyer, creditDays: 30, creditLimit: '90000000.00', reason: 'E2E: terms' }); await call(o, 'put', `/sales/party-price-lists/${buyer}`, { partyId: buyer, priceListId: list.id, reason: 'E2E: price list' });
  const accounts = (await call<{ items: { id: string; cash: boolean }[] }>(r, 'get', `/money-accounts?input=${enc({})}`)).items; bank = accounts.find((a) => !a.cash)!.id; cash = accounts.find((a) => a.cash)!.id;
});
test.afterAll(async () => { await r.dispose(); await o.dispose(); });

type Line = { order: string; line: string; serialNo: string; day: string };
async function order(day = today): Promise<Line> {
  const { id } = await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: buyer, businessDate: day, notes: null, lines: [{ itemId, qty: '1', rate: '80000.00', discountPercent: '0' }] }); await call(r, 'post', `/sales/orders/${id}/confirm`, { id });
  return { order: id, line: (await call<{ lines: { id: string }[] }>(r, 'get', `/sales/orders/${id}?input=${enc({ id })}`)).lines[0]!.id, serialNo: serial(++n), day };
}
const book = async (l: Line, amount: string) => { const b = await call<{ id: string; receipt: { id: string } }>(r, 'post', '/sales/bookings', { orderLineId: l.line, serialNo: l.serialNo, advance: { amount, accountId: bank, businessDate: l.day } }); return { id: b.id, receipt: b.receipt.id }; };
const more = async (b: { id: string }, amount: string, day = today) => (await call<{ id: string }>(r, 'post', `/sales/bookings/${b.id}/advance`, { id: b.id, amount, accountId: bank, businessDate: day })).id;
async function deliver(l: Line): Promise<string> {
  const dn = await call<{ id: string }>(r, 'post', '/sales/deliveries', { orderId: l.order, locationId: placeId, businessDate: l.day, notes: null, lines: [{ orderLineId: l.line, qty: '1', batches: [{ batchId, qty: '1' }], serials: [l.serialNo] }] });
  await call(r, 'post', `/sales/deliveries/${dn.id}/post`, { id: dn.id }); return (await call<{ lines: { id: string }[] }>(r, 'get', `/sales/deliveries/${dn.id}?input=${enc({ id: dn.id })}`)).lines[0]!.id;
}
const draft = async (lines: string[], day = today) => (await call<{ id: string }>(r, 'post', '/sales/invoices', { partyId: buyer, businessDate: day, notes: null, lines: lines.map((deliveryLineId) => ({ deliveryLineId, qty: '1' })) })).id;
const post = (id: string) => call<{ number: string; total: string }>(r, 'post', `/sales/invoices/${id}/post`, { id });
type Pay = { left: string; allocated: string; status: string; allocations: { id: string; documentId: string; amount: string; businessDate: string }[] };
const payment = (id: string) => call<Pay>(r, 'get', `/payments/${id}?input=${enc({ id })}`);
const onInvoice = (p: Pay, id: string) => p.allocations.filter((a) => a.documentId === id).map((a) => [a.amount, a.businessDate]);
const advance = async (id: string) => (await call<{ advance: { taken: string; left: string } }>(r, 'get', `/sales/bookings/${id}?input=${enc({ id })}`)).advance;
const card = (page: Page, label: string) => main(page).locator('.record-card').filter({ hasText: label }).locator('dd');
async function confirmOn(page: Page, id: string) { await page.goto(`/sales/invoices/${id}`); await btn(page, 'Confirm').click(); const d = page.getByRole('dialog'); await d.getByRole('button', { name: 'Confirm' }).click(); await expect(d).toHaveCount(0); await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(/^Invoice \S+/); }

test.describe('on the pages', () => {
  test.use({ expectedStatuses: [409, 422] });
  test('1105-1 the advance goes onto the invoice as it posts; cancelling asks for it back first; the next invoice takes it again', async ({ page, baseURL }) => {
    const l = await order(), b = await book(l, '20000.50'), dl = await deliver(l), id = await draft([dl]); expect(await advance(b.id)).toEqual({ taken: '20000.50', left: '20000.50' });
    await as(page, baseURL!, 'admin'); await confirmOn(page, id);
    await expect(card(page, 'Amount due')).toHaveText(formatMoney('63999.50')); say('invoice page', await main(page).locator('.record-card').allInnerTexts()); await narrow(page);
    await btn(page, 'Register payment').click(); const reg = page.getByRole('dialog'); await expect(reg.getByLabel('Amount', { exact: true })).toHaveValue('63999.50'); say('Register payment says', (await reg.innerText()).replace(/\s+/g, ' ').slice(0, 300)); await page.keyboard.press('Escape'); await expect(reg).toHaveCount(0);
    await page.goto(`/sales/bookings/${b.id}`); await expect(card(page, 'Advance taken')).toHaveText(formatMoney('20000.50')); await expect(card(page, 'Advance left')).toHaveText(formatMoney('0.00'));
    // Cancelled while it's applied: refused, in words.
    const cancel = async () => { await page.goto(`/sales/invoices/${id}`); await main(page).getByRole('button', { name: /^More/ }).first().click(); await page.getByRole('menuitem', { name: 'Cancel the invoice' }).click(); const d = page.getByRole('dialog'); await d.getByLabel('Reason').fill('E2E: raised twice'); await d.getByRole('button', { name: 'Cancel the invoice' }).click(); return d; };
    const no = await cancel(); await expect(no).toContainText('Payments or credits are still applied to this invoice. Reverse them first.'); await no.getByRole('button', { name: 'Keep it' }).click(); await expect(no).toHaveCount(0);
    // Taken back on the receipt's page, then cancelled.
    await page.goto(`/accounts/payments/${b.receipt}`); await expect(card(page, 'Applied to bills')).toHaveText(formatMoney('20000.50')); await expect(card(page, 'Left')).toHaveText(formatMoney('0.00')); await main(page).getByRole('button', { name: /^Reverse the application of/ }).click();
    const back = page.getByRole('dialog'); const why = back.getByRole('textbox', { name: 'Reason' }); if (await why.count() > 0) await why.fill('E2E: taken back'); await back.getByRole('button', { name: 'Reverse the application' }).click(); await expect(back).toHaveCount(0); await expect(card(page, 'Left')).toHaveText(formatMoney('20000.50'));
    const yes = await cancel(); await expect(yes).toHaveCount(0); await expect(main(page)).toContainText('Cancelled'); expect(await advance(b.id)).toEqual({ taken: '20000.50', left: '20000.50' });
    const second = await draft([dl]); await confirmOn(page, second); await expect(card(page, 'Amount due')).toHaveText(formatMoney('63999.50')); const p = await payment(b.receipt); expect(onInvoice(p, second)).toEqual([['20000.50', today]]); expect(onInvoice(p, id)).toEqual([]); expect(p.left).toBe('0.00');
  });
});

test('1105-2 an advance bigger than the invoice pays it in full and the rest stays; two receipts, two bookings, one taken by hand', async ({ page, baseURL }) => {
  // 30,000 and 70,000 against 84,000: 16,000 is left.
  const l = await order(), b = await book(l, '30000.00'), extra = await more(b, '70000.00'), dl = await deliver(l), id = await draft([dl]); await as(page, baseURL!, 'admin'); await confirmOn(page, id);
  await expect(main(page)).toContainText('Paid'); await expect(btn(page, 'Register payment')).toHaveCount(0); say('paid in full', await main(page).locator('.record-card').allInnerTexts()); expect(await advance(b.id)).toEqual({ taken: '100000.00', left: '16000.00' });
  const ps = [await payment(b.receipt), await payment(extra)], used = ps.flatMap((p) => onInvoice(p, id).map(([a]) => Number(a))); say('from each receipt', used); expect(used.reduce((t, x) => t + x, 0)).toBe(84000); expect(ps.reduce((t, p) => t + Number(p.left), 0)).toBe(16000);
  const part = ps[0]!.left === '0.00' ? extra : b.receipt; await page.goto(`/accounts/payments/${part}`); await expect(card(page, 'Left')).toHaveText(formatMoney('16000.00')); await expect(btn(page, 'Apply to bills')).toHaveCount(1); await page.goto(`/sales/bookings/${b.id}`); await expect(card(page, 'Advance left')).toHaveText(formatMoney('16000.00'));
  // Two booked units on one invoice, and one nobody booked: only the advances, not the customer's other money.
  const two = [await order(), await order(), await order()], x = await book(two[0]!, '10000.00'), y = await book(two[1]!, '25000.00'), plain = (await call<{ id: string }>(r, 'post', '/payments', { kind: 'receipt', partyId: buyer, businessDate: today, amount: '5000.00', accountId: bank })).id;
  const dls: string[] = []; for (const t of two) dls.push(await deliver(t)); const both = await draft(dls); expect((await post(both)).total).toBe('252000.00'); expect([await advance(x.id), await advance(y.id)].map((a) => a.left)).toEqual(['0.00', '0.00']); expect((await payment(plain)).left).toBe('5000.00'); await page.goto(`/sales/invoices/${both}`); await expect(card(page, 'Amount due')).toHaveText(formatMoney('217000.00'));
  // A cancelled booking's leftover stays the customer's: the unit sold unbooked after it is due in full.
  const g = await order(), gone = await book(g, '9000.00'); await call(r, 'post', `/sales/bookings/${gone.id}/cancel`, { id: gone.id, businessDate: today, reason: 'E2E: changed their mind' }); const gid = await draft([await deliver(g)]); await post(gid); expect((await payment(gone.receipt)).left).toBe('9000.00'); await page.goto(`/sales/invoices/${gid}`); await expect(card(page, 'Amount due')).toHaveText(formatMoney(TOTAL));
});

test('1105-3 dated the later of receipt and invoice; someone with no booking or payment key posts it too; two posting at once', async ({ baseURL }) => {
  const l = await order(yesterday), b = await book(l, '12000.00'), late = await more(b, '3000.00', today), dl = await deliver(l), id = await draft([dl], yesterday); await post(id);
  expect(onInvoice(await payment(b.receipt), id)).toEqual([['12000.00', yesterday]]); expect(onInvoice(await payment(late), id)).toEqual([['3000.00', today]]);
  const role = `t_biller_${letters}`; await seedRole(role, `E2E biller ${u}`, ['session:read', 'invoices:read', 'invoices:write']); const biller = await apiSignIn(baseURL!, (await seedPerson(role, { name: `B biller ${u}` })).email);
  const m = await order(), c = await book(m, '7000.00'), mine = await draft([await deliver(m)]); const res = await biller.post(`/api/sales/invoices/${mine}/post`, { data: { id: mine }, headers: { 'idempotency-key': randomUUID() } }); say('a biller with no bookings or payments key posts', [res.status(), (await res.text()).slice(0, 200)]); expect(res.status()).toBe(200); expect((await advance(c.id)).left).toBe('0.00'); await biller.dispose();
  // Two invoices at once, and each once only when sent twice.
  const pair: { k: { id: string; receipt: string }; a: string; id: string }[] = []; for (const a of ['4000.00', '6000.00']) { const t = await order(), k = await book(t, a); pair.push({ k, a, id: await draft([await deliver(t)]) }); }
  const sent = await Promise.all([...pair, ...pair].map(async (p) => (await (p === pair[0] ? r : o).post(`/api/sales/invoices/${p.id}/post`, { data: { id: p.id }, headers: { 'idempotency-key': randomUUID() } })).status())); say('four posts of two invoices at once', sent);
  for (const p of pair) { const now = await payment(p.k.receipt); expect(onInvoice(now, p.id)).toEqual([[p.a, today]]); expect(now.left).toBe('0.00'); }
});

test('1111 a refund’s own page has nothing left; what it paid back is off the receipt', async ({ page, baseURL }) => {
  const pay = (kind: string, amount: string, accountId = bank, extra = {}) => call<{ id: string; status: string }>(r, 'post', '/payments', { kind, partyId: buyer, businessDate: today, amount, accountId, ...extra });
  const receipt = await pay('receipt', '1000.50'), big = await pay('receipt', '300000.00'), refund = await pay('refund', '100.25', bank, { refundOf: receipt.id }), waiting = await pay('refund', '210000.00', cash, { refundOf: big.id }); say('the big cash refund', waiting.status);
  await as(page, baseURL!, 'admin');
  for (const [id, amount, rest] of [[refund.id, '100.25', '0.00'], [waiting.id, '210000.00', '0.00'], [receipt.id, '1000.50', '900.25']] as const) { await page.goto(`/accounts/payments/${id}`); await expect(card(page, 'Amount')).toHaveText(formatMoney(amount)); await expect(card(page, 'Left')).toHaveText(formatMoney(rest)); if (id === refund.id) { for (const x of ['Apply to bills', 'Refund it']) await expect(btn(page, x)).toHaveCount(0); await narrow(page); } }
  // Made on the page, too; then cancelled, which gives the receipt its money back.
  await page.goto(`/accounts/payments/${receipt.id}`); await btn(page, 'Refund it').click(); const d = page.getByRole('dialog'); await d.getByLabel(/^Amount/).fill('900.25'); const acc = d.getByLabel(/account/i).first(); await acc.selectOption(bank); await d.getByRole('button', { name: 'Record the refund' }).click(); await expect(d).toHaveCount(0); await expect(card(page, 'Left')).toHaveText(formatMoney('0.00'));
  await call(r, 'post', `/payments/${refund.id}/cancel`, { id: refund.id, businessDate: today, reason: 'E2E: wrong account' }); await page.goto(`/accounts/payments/${refund.id}`); await expect(card(page, 'Left')).toHaveText(formatMoney('0.00')); await page.goto(`/accounts/payments/${receipt.id}`); await expect(card(page, 'Left')).toHaveText(formatMoney('100.25'));
});
