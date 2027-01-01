// Test round only, never merged (radcore-erp#1171): agents and their commission terms (D-055, slice 1). Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { btn, call, enc, main, narrow, sql } from './o3.ts';
import { apiSignIn, builtInRoles, changePerson, seedPerson } from './people.ts';

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] }, expectedStatuses: [400, 403, 409, 422] });
test.describe.configure({ timeout: 300_000, mode: 'serial' });
const u = randomUUID().slice(0, 5).toUpperCase(), say = (what: string, v: unknown) => console.log(`O1171 ${what} => ${JSON.stringify(v)}`);
type Agent = { partyId: string; name: string; basis: string; figure: string; active: boolean };
const api: Record<string, APIRequestContext> = {}, ids: Record<string, string> = {}, NAMES = { one: `Agent one ${u}`, two: `Agent two ${u} with quite a long trading name, Pune`, plain: `Supplier plain ${u}`, buyer: `Customer only ${u}`, off: `Supplier off ${u}` } as const; type K = keyof typeof NAMES;
const agents = async (r = api['admin']!) => (await call<{ items: Agent[] }>(r, 'get', `/agents?input=${enc({})}`)).items, of = async (k: K) => (await agents()).find((a) => a.partyId === ids[k]), terms = (a: Agent | undefined) => a === undefined ? null : [a.basis, a.figure, a.active];
async function put(r: APIRequestContext, k: K, data: object): Promise<string> { const res = await r.put(`/api/agents/${ids[k]!}`, { data: { partyId: ids[k]!, basis: 'percent', figure: '3', active: true, ...data }, headers: { 'idempotency-key': randomUUID(), 'sec-fetch-site': 'same-origin' } }); return res.status() === 200 ? 'ok' : /"code":"([a-z_]+)"/.exec(await res.text())?.[1] ?? String(res.status()); }

test.beforeAll(async ({ baseURL }) => {
  for (const k of (await builtInRoles()).map((x) => x.key)) api[k] = await apiSignIn(baseURL!, (await seedPerson(k, { name: `V ${k.replaceAll('_', '-')} ${u}` })).email);
  for (const k of Object.keys(NAMES) as K[]) ids[k] = (await call<{ id: string }>(api['admin']!, 'post', '/parties', { name: NAMES[k], kinds: [k === 'buyer' ? 'customer' : 'supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
  expect((await api['admin']!.patch(`/api/parties/${ids['off']!}`, { data: { id: ids['off']!, active: false }, headers: { 'idempotency-key': randomUUID() } })).status()).toBe(200);
});
test.afterAll(async () => { for (const r of Object.values(api)) await r.dispose(); });

test('1171-1 accounts adds a supplier as an agent, changes the terms, and switches them off and on', async ({ page }) => {
  await changePerson(page, (await api['accounts']!.storageState()).cookies); await page.goto('/accounts/agents'); page.on('dialog', (x) => { void x.accept(); }); await expect(page.getByRole('heading', { level: 1, name: 'Agents' })).toBeVisible(); await expect(btn(page, 'Add an agent')).toBeVisible(); say('the page before any', (await main(page).innerText()).replace(/\s+/g, ' ').slice(0, 300)); await narrow(page);
  const d = page.getByRole('dialog'), box = d.getByRole('combobox', { name: 'Supplier' }), fig = d.getByLabel('Percentage or amount'), save = () => d.getByRole('button', { name: 'Save' }).click(), row = (k: K) => main(page).getByRole('row').filter({ hasText: NAMES[k] });
  await btn(page, 'Add an agent').click(); await save(); await expect(fig).toHaveAttribute('aria-invalid', 'true'); say('nothing filled in', (await d.innerText()).replace(/\s+/g, ' ')); await narrow(page);
  await box.fill(NAMES.buyer); await expect(page.getByRole('option', { name: NAMES.buyer })).toHaveCount(0); await box.fill(NAMES.off); await expect(page.getByRole('option', { name: NAMES.off })).toHaveCount(0); await box.fill(NAMES.one); await page.getByRole('option', { name: NAMES.one }).click();
  for (const bad of ['0', '100.01', '-1', 'two', '2.555']) { await fig.fill(bad); await save(); await expect(fig, bad).toHaveAttribute('aria-invalid', 'true'); say(`"${bad}" percent`, (await d.innerText()).replace(/\s+/g, ' ').slice(-170)); } expect(await of('one')).toBeUndefined(); await expect(box).toHaveValue(NAMES.one);
  await fig.fill('2.5'); await save(); await expect(d).toHaveCount(0); await expect(row('one')).toContainText('2.5% of the value'); await expect(row('one')).toContainText('In use'); expect(terms(await of('one'))).toEqual(['percent', '2.50', true]); await narrow(page);
  // Terms changed to a fixed amount, over 100 rupees; what was saved is filled in.
  await btn(page, `Change ${NAMES.one}`).click(); await expect(d.getByRole('radio', { name: 'A percentage of the value before GST' })).toBeChecked(); say('the figure filled in on a change', await fig.inputValue()); await d.getByRole('radio', { name: 'A fixed amount for each scooter' }).check(); await fig.fill('1500.50'); await narrow(page); await save(); await expect(d).toHaveCount(0); await expect(row('one')).toContainText(/₹1,500\.50 a scooter/); expect(terms(await of('one'))).toEqual(['fixed', '1500.50', true]);
  // Back to a percentage with the old amount left in: refused.
  await btn(page, `Change ${NAMES.one}`).click(); await d.getByRole('radio', { name: 'A percentage of the value before GST' }).check(); await save(); await expect(d).toContainText('no more than 100 for a percentage'); await d.getByRole('button', { name: 'Cancel' }).click(); await expect(d).toHaveCount(0); expect(terms(await of('one'))).toEqual(['fixed', '1500.50', true]);
  await btn(page, `Switch off ${NAMES.one}`).click(); await expect(row('one')).toContainText('Switched off'); expect(terms(await of('one'))).toEqual(['fixed', '1500.50', false]); await expect(btn(page, `Switch on ${NAMES.one}`)).toBeVisible();
  // Terms changed while switched off: they stay off.
  await btn(page, `Change ${NAMES.one}`).click(); await fig.fill('1600'); await save(); await expect(d).toHaveCount(0); await expect(row('one')).toContainText(/₹1,600\.00 a scooter/); expect(terms(await of('one'))).toEqual(['fixed', '1600.00', false]); await btn(page, `Switch on ${NAMES.one}`).click(); await expect(row('one')).toContainText('In use'); await page.reload(); await expect(row('one')).toContainText('In use'); expect(terms(await of('one'))).toEqual(['fixed', '1600.00', true]);
  await btn(page, 'Add an agent').click(); await box.fill(NAMES.two.slice(0, 20)); await page.getByRole('option', { name: NAMES.two }).click(); await fig.fill('100'); await save(); await expect(d).toHaveCount(0); await expect(row('two')).toContainText('100% of the value'); await narrow(page);
});

test('1171-2 only Admin, Owner and Accounts see or change agents; the server refuses the rest', async ({ page }) => {
  const may: Record<string, string[]> = {}; for (const [k, r] of Object.entries(api)) may[k] = [String((await r.get(`/api/agents?input=${enc({})}`)).status()), await put(r, 'plain', { figure: '3' })]; say('read, write', may); for (const [k, v] of Object.entries(may)) expect(v, k).toEqual(['admin', 'owner', 'accounts'].includes(k) ? ['200', 'ok'] : ['403', 'forbidden']);
  expect([await put(api['owner']!, 'buyer', {}), await put(api['owner']!, 'plain', { figure: '0' }), await put(api['owner']!, 'plain', { figure: '101' }), await put(api['owner']!, 'plain', { basis: 'hourly' })]).toEqual(['not_a_supplier', 'validation_failed', 'validation_failed', 'validation_failed']); expect(await of('buyer')).toBeUndefined(); say('a supplier switched off in Masters, by hand', await put(api['owner']!, 'off', {}));
  await changePerson(page, (await api['sales']!.storageState()).cookies); await page.goto('/accounts/agents'); await expect(main(page)).toContainText('You can’t see agents. Ask an admin if you need to.'); await expect(btn(page, 'Add an agent')).toHaveCount(0); await narrow(page);
  await changePerson(page, (await api['owner']!.storageState()).cookies); await page.goto('/accounts'); await page.goto('/accounts/agents'); await expect(btn(page, 'Add an agent')).toBeVisible(); say('the menu names it', await page.getByRole('link', { name: 'Agents', exact: true }).count());
  const log = await sql(`select count(*)::int as n from radcore.audit_log where table_name = 'agents'`); expect(Number(log[0]!['n'])).toBeGreaterThan(3);
});

test('1171-3 what the page does when its copy is old, or a switch is refused', async ({ page }) => {
  await changePerson(page, (await api['accounts']!.storageState()).cookies); await page.goto('/accounts/agents'); const row = (k: K) => main(page).getByRole('row').filter({ hasText: NAMES[k] }); await expect(row('plain')).toContainText('3% of the value');
  // The owner raises the rate while this page is open; switching off from here shouldn't put the old rate back.
  expect(await put(api['owner']!, 'plain', { figure: '7' })).toBe('ok'); await btn(page, `Switch off ${NAMES.plain}`).click(); await expect(row('plain')).toContainText('Switched off'); say('the rate after an old page switched off (7.00 is right)', terms(await of('plain')));
  // Picked again through "Add an agent": does it come back on without saying so?
  const d = page.getByRole('dialog'); await btn(page, 'Add an agent').click(); await d.getByRole('combobox', { name: 'Supplier' }).fill(NAMES.plain); await page.getByRole('option', { name: NAMES.plain }).click(); await d.getByLabel('Percentage or amount').fill('4'); await d.getByRole('button', { name: 'Save' }).click(); await expect(d).toHaveCount(0); say('a switched-off agent added again', terms(await of('plain')));
  // No longer a supplier: the switch is refused, and the page should say why.
  expect((await api['admin']!.patch(`/api/parties/${ids['plain']!}`, { data: { id: ids['plain']!, kinds: ['customer'] }, headers: { 'idempotency-key': randomUUID(), 'sec-fetch-site': 'same-origin' } })).status()).toBe(200); await expect(row('plain')).toContainText('In use'); await page.reload(); await expect(row('plain')).toBeVisible(); const said = page.waitForResponse((x) => x.request().method() === 'PUT'); await btn(page, `Switch off ${NAMES.plain}`).click(); say('the switch answers', (await said).status()); await page.waitForTimeout(1500); say('what the page then says', { alerts: await page.getByRole('alert').allInnerTexts(), status: await page.getByRole('status').allInnerTexts(), row: (await row('plain').innerText()).replace(/\s+/g, ' ') });
  expect(terms(await of('plain'))?.[2], 'still on').toBe(true);
});
