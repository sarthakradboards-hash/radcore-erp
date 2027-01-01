// Test round only, never merged (radcore-erp#1160): who rode a franchise's vehicle away (D-054). Made-up people.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { formatDate, indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { btn, call, enc, main, narrow, sql, today } from './o3.ts';
import { apiSignIn, builtInRoles, changePerson, seedPerson, seedRole } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] }, expectedStatuses: [400, 403, 404, 409, 422] });
test.describe.configure({ mode: 'serial', timeout: 300_000 });
const u = randomUUID().slice(0, 5).toUpperCase(), say = (what: string, v: unknown) => console.log(`O1160 ${what} => ${JSON.stringify(v)}`);
const ago = (n: number) => indiaDate(new Date(Date.now() - n * 86_400_000)), SOLD = ago(3), RIDER = `Ridername ${u}`, PHONE = '9876501357', SHOWN = /98765\s?01357/;
const api: Record<string, APIRequestContext> = {}, unit: Record<string, string> = {}, delivery: Record<string, { id: string; line: string }> = {}; let invoiceB = '', locationId = '', batchId = '';
async function ask(r: APIRequestContext, method: 'get' | 'post', path: string, data: object = {}): Promise<string> {
  const res = method === 'get' ? await r.get(`/api${path}?input=${enc(data)}`) : await r.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID() } }); if (res.status() === 200) return 'ok';
  const text = await res.text(); return /^\{"code":"([a-z_]+)"/.exec(text)?.[1] ?? `${res.status()} ${text.slice(0, 160)}`;
}
const as = async (page: Page, role: string) => changePerson(page, (await api[role]!.storageState()).cookies), ride = (r: APIRequestContext, id: string, o: object = {}) => ask(r, 'post', `/service/units/${id}/rider`, { id, name: RIDER, phone: PHONE, boughtOn: today, ...o });
const read = async (role: string, id: string) => (await api[role]!.get(`/api/service/units/${id}?input=${enc({ id })}`, { headers: { 'sec-fetch-site': 'same-origin' } })).text(), box = (page: Page) => main(page);

test.beforeAll(async ({ baseURL }) => {
  for (const k of (await builtInRoles()).map((x) => x.key)) api[k] = await apiSignIn(baseURL!, (await seedPerson(k, { name: `V ${k.replaceAll('_', '-')} ${u}` })).email);
  const r = api['admin']!, o = api['owner']!; await openYearFor(SOLD); await openYearFor(today); await call(r, 'put', '/gst/rates', { hsn: '8711', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
  const { id: categoryId } = await call<{ id: string }>(r, 'post', '/item-categories', { name: `V goods ${u}` }), { id: itemId } = await call<{ id: string }>(r, 'post', '/items', { sku: `VH-${u}`, name: `V vehicle ${u}`, categoryId, hsn: '8711', unit: 'NOS', barcode: null, serialised: true, hasChassis: true, purchasePrice: '500' });
  locationId = (await call<{ id: string }>(r, 'post', '/stock/locations', { code: `V-${u}`, name: `V store ${u}`, kind: 'store' })).id; const names = ['A', 'B', 'C', 'D', 'E'].map((x) => `SN${x}${u}`);
  batchId = (await receiveStock([{ itemId, qty: '5', rate: '500', units: names.map((serialNo, i) => ({ serialNo, chassisNo: `CH${i}${u}0000000000`.slice(0, 17) })) }], locationId, ago(5)))[itemId]!; for (const x of await sql('select id, serial_no from radcore.units where item_id = $1', [itemId])) unit[String(x['serial_no'])[2]!] = String(x['id']);
  const party = async (name: string, kinds: string[]) => { const { id } = await call<{ id: string }>(r, 'post', '/parties', { name, kinds, gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: `${u} Estate`, addressLine2: null, city: 'Pune', pincode: '411001' }); await call(r, 'put', `/parties/${id}/credit`, { id, creditDays: 60, creditLimit: '9000000.00', reason: 'E2E: terms' });
    const list = await call<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `V list ${name}`, taxInclusive: false }); await call(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId, rate: '1000.00' }] }); await call(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    const q = (await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/price-list?input=${enc({ filter: {}, limit: 100 })}`)).items.find((p) => p.recordId === list.draftId)!.id, { versionHash } = await call<{ versionHash: string }>(o, 'get', `/approvals/price-list/${q}?input=${enc({ id: q })}`); await call(o, 'post', `/approvals/price-list/${q}/decision`, { id: q, decision: 'approve', versionHash }); await call(o, 'put', `/sales/party-price-lists/${id}`, { partyId: id, priceListId: list.id, reason: 'E2E: price list' }); await sql('update radcore.price_list_versions set in_force_from = $2 where id = $1', [list.draftId, '2026-04-01'], true); return id; };
  const franchise = await party(`V franchise ${u}`, ['franchisee']), dealer = await party(`V dealer ${u}`, ['dealer']);
  // A and B to the franchise, billed; C to a dealer, billed; D to the franchise, not billed yet; E still in stock.
  for (const [k, who, billed] of [['A', franchise, true], ['B', franchise, true], ['C', dealer, true], ['D', franchise, false]] as const) {
    const so = await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: who, businessDate: SOLD, notes: null, lines: [{ itemId, qty: '1', rate: '1000.00', discountPercent: '0' }] }); await call(r, 'post', `/sales/orders/${so.id}/confirm`, { id: so.id }); const ol = (await call<{ lines: { id: string }[] }>(r, 'get', `/sales/orders/${so.id}?input=${enc({ id: so.id })}`)).lines[0]!.id;
    const dn = await call<{ id: string }>(r, 'post', '/sales/deliveries', { orderId: so.id, locationId, businessDate: SOLD, notes: null, lines: [{ orderLineId: ol, qty: '1', batches: [{ batchId, qty: '1' }], serials: [`SN${k}${u}`] }] }); await call(r, 'post', `/sales/deliveries/${dn.id}/post`, { id: dn.id }); const line = (await call<{ lines: { id: string }[] }>(r, 'get', `/sales/deliveries/${dn.id}?input=${enc({ id: dn.id })}`)).lines[0]!.id; delivery[k] = { id: dn.id, line }; if (!billed) continue;
    const inv = await call<{ id: string }>(r, 'post', '/sales/invoices', { partyId: who, businessDate: SOLD, notes: null, shipTo: null, lines: [{ deliveryLineId: line, qty: '1' }] }); await call(r, 'post', `/sales/invoices/${inv.id}/post`, { id: inv.id }); if (k === 'B') invoiceB = inv.id;
  }
});
test.afterAll(async () => { for (const r of Object.values(api)) await r.dispose(); });

test('1160-1 sales records the rider on the unit’s page, within the dates, and corrects it', async ({ page }) => {
  await as(page, 'sales'); await page.goto(`/stock/units/${unit['A']!}`); const d = page.getByRole('dialog'), save = () => d.getByRole('button', { name: 'Save the rider' }).click(); await expect(box(page)).toContainText('Who rode this away hasn’t been recorded.'); await narrow(page);
  await btn(page, 'Record the rider').click(); await expect(d.getByLabel('Date bought')).toHaveValue(today); await save(); await expect(d).toContainText('Enter the rider’s name'); await expect(d).toContainText('Enter a valid phone number'); await narrow(page);
  await d.getByLabel('Rider’s name').fill(RIDER); for (const bad of ['12345', 'ninety', '98765']) { await d.getByLabel('Mobile number').fill(bad); await save(); await expect(d).toContainText('Enter a valid phone number'); } await d.getByLabel('Mobile number').fill(PHONE);
  for (const bad of [ago(4), ago(-1)]) { await d.getByLabel('Date bought').fill(bad); await save(); await expect(d).toContainText(/The date must be from our invoice’s date to today|Pick a date from our invoice’s to today/); } say('the date refused', (await d.innerText()).replace(/\s+/g, ' ')); await expect(d.getByLabel('Rider’s name')).toHaveValue(RIDER); expect(await read('admin', unit['A']!)).toContain('"rider":null');
  await d.getByLabel('Date bought').fill(SOLD); await save(); await expect(d).toHaveCount(0); await expect(box(page)).toContainText(RIDER); await expect(box(page)).toContainText(SHOWN); await expect(box(page).locator('dt', { hasText: 'Date bought' }).locator('xpath=following-sibling::dd[1]')).toHaveText(formatDate(SOLD)); await narrow(page);
  await btn(page, 'Change the rider').click(); await expect(d.getByLabel('Rider’s name')).toHaveValue(RIDER); await expect(d.getByLabel('Mobile number')).toHaveValue(new RegExp(PHONE)); await expect(d).toContainText('Change the rider'); await expect(d.getByLabel('Date bought')).toHaveValue(SOLD); await d.getByLabel('Rider’s name').fill(`${RIDER} two`); await d.getByLabel('Date bought').fill(today); await save(); await expect(d).toHaveCount(0); await expect(box(page)).toContainText(`${RIDER} two`); expect((await sql('select count(*)::int as n from radcore.unit_riders where unit_id = $1', [unit['A']!]))[0]!['n']).toBe(1); await page.reload(); await expect(box(page)).toContainText(`${RIDER} two`);
  // Not a franchise's, not billed, in stock: no button, and refused.
  for (const k of ['C', 'D', 'E']) { await page.goto(`/stock/units/${unit[k]!}`); await expect(page.getByRole('heading', { level: 1 })).toBeVisible(); await expect(box(page)).toContainText('Warranty'); await expect(btn(page, 'Record the rider')).toHaveCount(0); expect(await ride(api['sales']!, unit[k]!), k).toBe('not_franchise_sale'); }
});

test('1160-2 the phone and name are hidden from whoever may not see them, and only four roles record one', async ({ page }) => {
  const seen: Record<string, string> = {}, may: Record<string, string> = {}; for (const k of Object.keys(api)) { const t = await read(k, unit['A']!); seen[k] = t.includes(PHONE) ? 'whole' : t.includes('"masked"') ? 'hidden' : t.slice(0, 40); if (!['admin', 'sales', 'counter', 'service_head', 'owner'].includes(k)) expect(t, k).not.toMatch(new RegExp(`${PHONE}|${RIDER}`)); may[k] = await ride(api[k]!, unit['C']!); }
  say('whose reading shows the rider', seen); say('who may record one (not_franchise_sale is a yes)', may); expect(seen).toMatchObject({ admin: 'whole', sales: 'whole', counter: 'whole', stores: 'hidden' }); for (const [k, v] of Object.entries(may)) expect(v, k).toBe(['admin', 'sales', 'counter', 'service_head'].includes(k) ? 'not_franchise_sale' : 'forbidden');
  await as(page, 'stores'); await page.goto(`/stock/units/${unit['A']!}`); await expect(box(page)).toContainText('Date bought'); await expect(box(page)).not.toContainText(RIDER); await expect(box(page)).not.toContainText(SHOWN); await expect(btn(page, 'Change the rider')).toHaveCount(0); say('stores reads', (await box(page).locator('dl').filter({ hasText: 'Date bought' }).innerText()).replace(/\s+/g, ' ')); await narrow(page);
  // The history keeps neither; a search for the phone finds nobody new.
  const log = await sql(`select * from radcore.audit_log where table_name = 'unit_riders'`); expect(log.length).toBeGreaterThan(1); expect(JSON.stringify(log)).not.toMatch(new RegExp(`${PHONE}|${RIDER}`)); await as(page, 'admin'); await page.goto('/admin/audit'); await expect(box(page)).not.toContainText(RIDER);
});

test('1160-2b roles with and without units:register: the unit page, its answer, and every search', async ({ page, baseURL }) => {
  const ROLES: Record<string, { grants: string[]; sees: 'whole' | 'hidden' | 'nothing' }> = {
    rider_with: { grants: ['session:read', 'stock:read', 'units:register'], sees: 'whole' },
    rider_with_sales: { grants: ['session:read', 'stock:read', 'sales:read', 'units:register'], sees: 'whole' },
    rider_sales: { grants: ['session:read', 'stock:read', 'sales:read'], sees: 'hidden' },
    rider_contacts: { grants: ['session:read', 'stock:read', 'sales:read', 'parties:read', 'parties:contact', 'suppliers:contact', 'leads:read', 'leads:contact', 'jobs:read', 'jobs:intake'], sees: 'hidden' },
    rider_stock: { grants: ['session:read', 'stock:read'], sees: 'nothing' },
    rider_pii: { grants: ['session:read', 'stock:read', 'sales:read', 'pii:read'], sees: 'whole' },
  };
  const name = `${RIDER} two`, found: Record<string, unknown> = {};
  for (const [key, x] of Object.entries(ROLES)) {
    await seedRole(key, `V ${key}`, x.grants); const r = api[key] = await apiSignIn(baseURL!, (await seedPerson(key, { name: `V ${key} ${u}` })).email);
    const answer = await read(key, unit['A']!), { rider } = JSON.parse(answer) as { rider: unknown };
    // Without the browser's own mark even a role that may see them gets them hidden.
    const bare = await (await r.get(`/api/service/units/${unit['A']!}?input=${enc({ id: unit['A']! })}`)).text();
    await changePerson(page, (await r.storageState()).cookies); await page.goto(`/stock/units/${unit['A']!}`); await expect(page.getByRole('heading', { level: 1 })).toBeVisible(); await expect(box(page)).toContainText('Warranty');
    const html = await page.content(), shown = (await box(page).innerText()).replace(/\s+/g, ' ');
    const hits: Record<string, string[]> = {};
    for (const q of [PHONE, `+91${PHONE}`, PHONE.slice(-5), RIDER, name]) {
      const res = await r.post('/api/search/find', { data: { q }, headers: { 'sec-fetch-site': 'same-origin' } }); expect(res.status(), `${key} searches ${q}`).toBe(200);
      const t = await res.text(); hits[q] = (JSON.parse(t) as { hits: { kind: string; title: string }[] }).hits.map((h) => `${h.kind} ${h.title}`); expect.soft(t, `${key} searches ${q}`).not.toMatch(new RegExp(`${PHONE}|${RIDER}`));
    }
    await page.goto('/stock/units'); await expect(page.getByRole('heading', { level: 1 })).toBeVisible(); await page.waitForLoadState('networkidle'); expect.soft(await page.content(), `${key}: the units list`).not.toMatch(new RegExp(`${PHONE}|${RIDER}`));
    found[key] = { rider, hits, page: shown.includes(name) ? 'name shown' : shown.includes('Date bought') ? 'hidden' : 'no rider', button: shown.includes('Change the rider') };
    const whole = x.sees === 'whole'; expect.soft(answer.includes(PHONE) && answer.includes(name), `${key}: the answer`).toBe(whole); expect.soft(shown.includes(name) && SHOWN.test(shown), `${key}: the page`).toBe(whole);
    expect.soft(bare, `${key}: not from our page`).not.toMatch(new RegExp(`${PHONE}|${RIDER}`)); if (!whole) { expect.soft(answer, key).not.toMatch(new RegExp(`${PHONE}|${RIDER}`)); expect.soft(html, `${key}: the page's source`).not.toMatch(new RegExp(`${PHONE}|${RIDER}`)); }
    if (x.sees === 'nothing') { expect.soft(rider, key).toBeNull(); expect.soft(shown, key).not.toContain('Date bought'); } expect.soft(shown.includes('Change the rider'), `${key}: the button`).toBe(x.grants.includes('units:register'));
    expect.soft(await ride(r, unit['C']!), `${key} records one`).toBe(x.grants.includes('units:register') ? 'not_franchise_sale' : 'forbidden');
  }
  say('who sees the rider', found);
});

test('1160-2c every screen that could name the rider, and every answer behind it, for people without units:register', async ({ page }) => {
  test.setTimeout(900_000); const leaks: string[] = [], opened: Record<string, number> = {}, answers: Record<string, number> = {}; let who = '', where = ''; const waiting: Promise<void>[] = [];
  page.on('response', (res) => { if (!/\/api\//.test(res.url())) return; const at = `${who} on ${where}: ${new URL(res.url()).pathname}`; answers[who] = (answers[who] ?? 0) + 1; waiting.push(res.text().then((t) => { if (new RegExp(`${PHONE}|${RIDER}`).test(t)) leaks.push(at); }, () => undefined)); });
  const order = String((await sql('select order_id from radcore.deliveries where id = $1', [delivery['A']!.id]))[0]!['order_id']), inv = String((await sql('select i.id from radcore.invoices i join radcore.invoice_lines l on l.invoice_id = i.id where l.delivery_line_id = $1 limit 1', [delivery['A']!.line]))[0]!['id']), party = String((await sql('select party_id from radcore.invoices where id = $1', [inv]))[0]!['party_id']), itemId = String((await sql('select item_id from radcore.units where id = $1', [unit['A']!]))[0]!['item_id']);
  const screens = [`/stock/units/${unit['A']!}`, '/stock/units', '/stock/on-hand', `/admin/items/${itemId}`, `/sales/orders/${order}`, `/sales/deliveries/${delivery['A']!.id}`, `/sales/invoices/${inv}`, '/sales/deliveries', '/sales/invoices', `/admin/parties/${party}`, '/admin/parties', '/workshop/jobs', '/workshop/jobs/new', '/crm/leads', '/approvals', '/'];
  for (const role of ['rider_sales', 'rider_contacts', 'rider_stock', 'stores', 'accounts', 'operations', 'marketing', 'hr', 'technician']) {
    who = role; await as(page, role);
    for (const path of screens) { where = path.replace(/[0-9a-f-]{36}/, 'ID'); const res = await page.goto(path); if (res?.status() === 404) { opened[`no page ${where}`] = 1; continue; } await expect(main(page)).toBeVisible(); await page.waitForLoadState('networkidle'); opened[role] = (opened[role] ?? 0) + 1; if (new RegExp(`${PHONE}|${RIDER}`).test(await page.content()) || SHOWN.test(await page.locator('body').innerText())) leaks.push(`${role} sees it on ${where}`); }
  }
  await Promise.all(waiting); say('screens opened, answers read', [opened, answers]); say('leaks', leaks); expect(leaks).toEqual([]);
});

test('1160-3 a return from the franchise, or cancelling our invoice, ends it', async ({ page }) => {
  const r = api['admin']!; expect(await ride(api['counter']!, unit['B']!)).toBe('ok'); expect(await read('sales', unit['B']!)).toContain(PHONE);
  await call(r, 'post', `/sales/invoices/${invoiceB}/cancel`, { id: invoiceB, businessDate: today, reason: 'E2E: raised wrongly' }); expect(await ride(api['counter']!, unit['B']!)).toBe('not_franchise_sale'); await as(page, 'sales'); await page.goto(`/stock/units/${unit['B']!}`); await expect(page.getByRole('heading', { level: 1 })).toBeVisible(); await expect(box(page)).toContainText('Warranty'); say('our invoice cancelled, the goods still out: the rider is still on the page', (await box(page).innerText()).includes(RIDER)); await expect(page.getByRole('button', { name: /the rider$/ })).toHaveCount(0);
  const { id: rejects } = await call<{ id: string }>(r, 'post', '/stock/locations', { code: `VR-${u}`, name: `V rejected ${u}`, kind: 'rejected' }); const back = await call<{ id: string }>(r, 'post', '/sales/delivery-returns', { deliveryId: delivery['B']!.id, locationId: rejects, businessDate: today, notes: null, lines: [{ deliveryLineId: delivery['B']!.line, qty: '1', batches: [{ batchId, qty: '1' }], serials: [`SN-B`.replace('-', '') + u] }] }); await call(r, 'post', `/sales/delivery-returns/${back.id}/post`, { id: back.id });
  expect(await read('sales', unit['B']!)).toContain('"rider":null'); expect(await read('sales', unit['B']!)).not.toContain(PHONE); expect(await ride(api['sales']!, unit['B']!)).toBe('not_franchise_sale'); await page.reload(); await expect(box(page)).toContainText('Warranty'); await expect(box(page)).not.toContainText(RIDER); await narrow(page); expect(await read('sales', unit['A']!), 'the other vehicle keeps its rider').toContain(`${RIDER} two`);
});
