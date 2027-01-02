// Re-inspection (RAD-278, D-036): a sold scooter comes back into a rejects place, is re-inspected as used there, and
// can be sold again from the store it went to. The sale and the return are made through the API; the books check ends it.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 6).toUpperCase();
const ITEM = `Reinspect scooter ${u}`;
const CHASSIS = `MA1RI${u}`;
const SPARE = `MA1RJ${u}`;
const STORE = `Reinspect store ${u}`;
const REJECTS = `Reinspect rejects ${u}`;

async function api<T>(request: APIRequestContext, method: 'get' | 'post' | 'put', path: string, data?: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = await request[method](`/api${path}`, method === 'get' ? {} : { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test('a returned scooter is re-inspected out of rejects and can be sold again', async ({ page, browser, baseURL }) => {
  test.setTimeout(180_000);
  const r = page.request;
  const today = indiaDate(new Date());
  const enc = (v: unknown) => encodeURIComponent(JSON.stringify(v));
  await openYearFor(today);
  await api(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
  const { id: categoryId } = await api<{ id: string }>(r, 'post', '/item-categories', { name: `Reinspect goods ${u}` });
  const { id: itemId } = await api<{ id: string }>(r, 'post', '/items', { sku: `RI-${u}`, name: ITEM, categoryId, hsn: '9503', unit: 'NOS',
    barcode: null, serialised: true, hasChassis: true, purchasePrice: '30000' });
  const place = async (code: string, name: string, kind: string) => (await api<{ id: string }>(r, 'post', '/stock/locations', { code, name, kind })).id;
  const storeId = await place(`RIS-${u}`, STORE, 'store');
  const rejectsId = await place(`RIR-${u}`, REJECTS, 'rejected');
  const serials = [`S${CHASSIS}`];
  const batchId = (await receiveStock([{ itemId, qty: '2', rate: '30000', units: [{ serialNo: serials[0]!, chassisNo: CHASSIS },
    { serialNo: `S${SPARE}`, chassisNo: SPARE }] }], storeId, today))[itemId]!;
  const { id: partyId } = await api<{ id: string }>(r, 'post', '/parties', { name: `Reinspect buyer ${u}`, kinds: ['customer'], gstin: null, pan: null,
    composition: false, stateCode: '27', phone: null, email: null, addressLine1: `${u} Road`, addressLine2: null, city: 'Pune', pincode: '411001' });
  await api(r, 'put', `/parties/${partyId}/credit`, { id: partyId, creditDays: 30, creditLimit: '1000000.00', reason: 'E2E: terms' });
  // An order confirms only against a list price (RAD-92): drafted, approved by the owner, given to the buyer.
  const list = await api<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `Reinspect list ${u}`, taxInclusive: false });
  await api(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId, rate: '45000' }] });
  await api(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    const o = owner.request;
    const pending = await api<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/price-list?input=${enc({ filter: {}, limit: 100 })}`);
    const request = pending.items.find((p) => p.recordId === list.draftId)!.id;
    const { versionHash } = await api<{ versionHash: string }>(o, 'get', `/approvals/price-list/${request}?input=${enc({ id: request })}`);
    await api(o, 'post', `/approvals/price-list/${request}/decision`, { id: request, decision: 'approve', versionHash });
    await api(o, 'put', `/sales/party-price-lists/${partyId}`, { partyId, priceListId: list.id, reason: 'E2E: price list' });
  } finally {
    await owner.close();
  }
  const order = async () => {
    const { id } = await api<{ id: string }>(r, 'post', '/sales/orders', { partyId, businessDate: today, notes: null,
      lines: [{ itemId, qty: '1', rate: '45000', discountPercent: '0' }] });
    await api(r, 'post', `/sales/orders/${id}/confirm`, { id });
    return id;
  };
  const orderId = await order();
  const lineOf = async (path: string, id: string) => (await api<{ lines: { id: string }[] }>(r, 'get', `${path}/${id}?input=${enc({ id })}`)).lines[0]!.id;
  const goods = { qty: '1', batches: [{ batchId, qty: '1' }], serials };
  const { id: deliveryId } = await api<{ id: string }>(r, 'post', '/sales/deliveries', { orderId, locationId: storeId, businessDate: today, notes: null,
    lines: [{ orderLineId: await lineOf('/sales/orders', orderId), ...goods }] });
  await api(r, 'post', `/sales/deliveries/${deliveryId}/post`, { id: deliveryId });

  // The return form (RAD-278): a service charge isn't offered, a line left empty isn't sent, each says what's still out.
  // The delivery is real; a second line and a service charge are added to what the form reads.
  await page.route(new RegExp(`/api/sales/deliveries/${deliveryId}(\\?|$)`), async (route) => {
    const res = await route.fetch();
    const json = (await res.json()) as { lines: Record<string, unknown>[] };
    const more = (name: string, stocked: boolean) => ({ ...json.lines[0], id: randomUUID(), name, serials: [], stocked });
    await route.fulfill({ response: res, json: { ...json, lines: [...json.lines, more('E2E left at home', true), more('E2E service charge', false)] } });
  });
  await page.goto(`/sales/delivery-returns/new?deliveryId=${deliveryId}`);
  const line = page.getByRole('group', { name: /^Line 1:/ });
  await expect(line).toContainText('1 still out');
  // Beside other goods an unticked vehicle holds no place.
  await expect(page.getByLabel('Return to').locator('option', { hasText: STORE })).toHaveCount(1);
  await expect(page.getByRole('group', { name: /^Line 2:/ })).toContainText('E2E left at home');
  await expect(page.getByText('E2E service charge')).toHaveCount(0);
  await line.getByRole('checkbox', { name: new RegExp(CHASSIS) }).check();
  await expect(line.getByRole('textbox', { name: /^Into / })).toHaveValue('1');
  await line.getByLabel(/^Condition of /).selectOption('used');
  await page.getByLabel('Return to').selectOption({ label: REJECTS });
  await page.getByLabel('Why the goods came back').fill('E2E: one stays with the buyer');
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole('button', { name: 'Save the return' }).click();
  await expect(page).toHaveURL(/\/sales\/delivery-returns\/[0-9a-f-]{36}$/);
  // Removing a line puts the keyboard on the one that takes its place.
  await page.goto(`/sales/delivery-returns/new?deliveryId=${deliveryId}`);
  await page.getByRole('button', { name: 'Remove line 2' }).click();
  await expect(line.getByLabel('Quantity coming back')).toBeFocused();
  // The vehicle's line on its own offers rejects places only, before its unit is ticked.
  await expect(page.getByLabel('Return to').locator('option', { hasText: STORE })).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });
  const { id: returnId } = await api<{ id: string }>(r, 'post', '/sales/delivery-returns', { deliveryId, locationId: rejectsId, businessDate: today, reason: 'Came back', notes: null,
    lines: [{ deliveryLineId: await lineOf('/sales/deliveries', deliveryId), ...goods, conditions: serials.map((serialNo) => ({ serialNo, condition: 'used' })) }] });
  await api(r, 'post', `/sales/delivery-returns/${returnId}/post`, { id: returnId });

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/stock/on-hand');
  await page.getByLabel('Item’s SKU or name').fill(`RI-${u}`);
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await page.getByRole('link', { name: `Re-inspect ${ITEM}, ${REJECTS}` }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Re-inspect');
  await expect(page.getByLabel('From', { exact: true })).toHaveValue(rejectsId);
  // Nothing is assumed about the condition: it is asked for.
  await expect(page.getByLabel('Condition found')).toHaveValue('');
  await page.getByRole('button', { name: 'Move back to stock' }).click();
  await expect(page.getByLabel('Condition found')).toHaveAccessibleDescription('Choose the condition found');
  await page.getByLabel('Condition found').selectOption('used');
  await page.getByRole('combobox', { name: 'To', exact: true }).fill(STORE);
  await page.getByRole('option', { name: STORE }).first().click();
  await page.getByLabel('Reason').fill('Checked and test ridden');
  await page.getByRole('checkbox', { name: new RegExp(CHASSIS) }).check();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Move back to stock' }).click();
  await expect(page).toHaveURL(/\/stock\/transfers\/[0-9a-f-]{36}$/);

  // For sale again: a new order's delivery from the store offers the same chassis.
  const next = await order();
  await page.goto(`/sales/orders/${next}`);
  await page.getByRole('main').getByRole('link', { name: 'Delivery', exact: true }).click();
  await page.getByLabel('Deliver from').selectOption({ label: STORE });
  await expect(page.getByRole('checkbox', { name: new RegExp(CHASSIS) })).toBeVisible();

  // A booked unit delivered and returned before its invoice: the booking is booked again and takes another unit.
  await page.goto(`/sales/bookings/new?orderId=${next}`);
  await page.getByLabel('Serial number of the unit').fill(serials[0]!);
  await page.getByLabel('Amount', { exact: true }).fill('1000');
  await page.getByLabel('Paid into').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Save the booking' }).click();
  await expect(page).toHaveURL(/\/sales\/bookings\/[0-9a-f-]{36}$/);
  const booking = page.url();
  const sent = await api<{ id: string }>(r, 'post', '/sales/deliveries', { orderId: next, locationId: storeId, businessDate: today, notes: null,
    lines: [{ orderLineId: await lineOf('/sales/orders', next), ...goods }] });
  await api(r, 'post', `/sales/deliveries/${sent.id}/post`, { id: sent.id });
  const back = await api<{ id: string }>(r, 'post', '/sales/delivery-returns', { deliveryId: sent.id, locationId: rejectsId, businessDate: today, reason: 'Faulty', notes: null,
    lines: [{ deliveryLineId: await lineOf('/sales/deliveries', sent.id), ...goods, conditions: serials.map((serialNo) => ({ serialNo, condition: 'used' })) }] });
  await api(r, 'post', `/sales/delivery-returns/${back.id}/post`, { id: back.id });
  await page.goto(booking);
  await expect(page.getByText(`Its unit ${serials[0]!} came back and isn’t held.`)).toBeVisible();
  await page.getByRole('button', { name: 'Choose a unit' }).click();
  const choose = page.getByRole('dialog', { name: 'Choose a unit' });
  await choose.getByLabel('Serial number of the unit').fill(`S${SPARE}`);
  await expectAccessible(page);
  await choose.getByRole('button', { name: 'Choose a unit' }).click();
  await expect(choose).toHaveCount(0);
  await expect(page.getByText('Held for this customer')).toBeVisible();
  await expect(page.getByRole('main')).toContainText(`S${SPARE}`);
});

for (const [what, reply, said] of [
  ['there are none', { status: 200, json: { items: [], next: null } }, 'There is no rejects place yet.'],
  ['they can’t be read', { status: 500, json: { code: 'internal', message: 'no', requestId: 'r', issues: [] } }, 'The rejects places couldn’t be read.'],
] as const) test(`the From list says why when ${what}`, async ({ page, pageProblems }) => {
  await page.route(/\/api\/stock\/locations\?/, (route) => route.fulfill(reply));
  await page.goto(`/stock/transfers/new?reinspect=${randomUUID()}`);
  await expect(page.getByLabel('From', { exact: true })).toHaveAccessibleDescription(new RegExp(said));
  pageProblems.splice(0);
});
