// Test round only, never merged (radcore-erp#1205): a supplier paid past the day's limit waits for the Owner (D-050). Made-up people.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, showTheme, test } from './fixtures.ts';
import { btn, call, enc, main, narrow, sql, today } from './o3.ts';
import { apiSignIn, builtInRoles, changePerson, seedPerson } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] }, expectedStatuses: [400, 403, 404, 409, 422] });
test.describe.configure({ mode: 'serial', timeout: 300_000 });
const u = randomUUID().slice(0, 5).toUpperCase(), say = (what: string, v: unknown) => console.log(`O1205 ${what} => ${JSON.stringify(v)}`), yesterday = indiaDate(new Date(Date.now() - 86_400_000)), BANK = `L bank ${u}`, flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const api: Record<string, APIRequestContext> = {}; let bank = '', cash = '', n = 0; type Kind = 'supplier-payment' | 'cash-limit'; type Waiting = { id: string; recordId: string };
const as = async (page: Page, role: string) => changePerson(page, (await api[role]!.storageState()).cookies), dialog = (page: Page) => page.getByRole('dialog');
async function tried(r: APIRequestContext, method: 'post' | 'put', path: string, data: object): Promise<string> { const res = await r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), 'sec-fetch-site': 'same-origin' } }), t = await res.text(); return res.status() === 200 ? (JSON.parse(t) as { status?: string }).status ?? 'ok' : /^\{"code":"([a-z_]+)"/.exec(t)?.[1] ?? `${res.status()} ${t.slice(0, 160)}`; }
const party = async (kinds: string[], name = `L party ${++n} ${u}`) => (await call<{ id: string }>(api['admin']!, 'post', '/parties', { name, kinds, gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
const pay = (role: string, partyId: string, amount: string, o: object = {}) => call<{ id: string; status: string; number: string | null }>(api[role]!, 'post', '/payments', { kind: 'payment', partyId, businessDate: today, amount, accountId: bank, ...o });
const waits = async (kind: Kind, payment: string) => (await call<{ items: Waiting[] }>(api['owner']!, 'get', `/approvals/${kind}?input=${enc({ filter: {}, limit: 100 })}`)).items.find((x) => x.recordId === payment)?.id;
async function decide(role: string, kind: Kind, request: string, yes: boolean): Promise<string> { const { versionHash } = await call<{ versionHash: string }>(api['owner']!, 'get', `/approvals/${kind}/${request}?input=${enc({ id: request })}`); return tried(api[role]!, 'post', `/approvals/${kind}/${request}/decision`, yes ? { id: request, decision: 'approve', versionHash } : { id: request, decision: 'reject', reason: 'E2E: not this week' }); }
const stored = async (id: string) => (await sql('select status, number from radcore.payments where id = $1', [id]))[0]!;

test.beforeAll(async ({ baseURL }) => {
  for (const k of (await builtInRoles()).map((x) => x.key)) api[k] = await apiSignIn(baseURL!, (await seedPerson(k, { name: `L ${k} ${u}` })).email);
  await openYearFor(yesterday); await openYearFor(today); cash = String((await sql(`select id from radcore.accounts where system_key = 'cash'`))[0]!['id']); const parentId = String((await sql(`select id from radcore.accounts where system_key = 'bank'`))[0]!['id']); await call(api['admin']!, 'post', '/accounts', { name: BANK, parentId }); bank = String((await sql('select id from radcore.accounts where name = $1', [BANK]))[0]!['id']);
});
test.afterAll(async () => { for (const r of Object.values(api)) await r.dispose(); });

test('1205-1 the day’s limit: 10,000.00 goes through, a paisa more waits, however it is split', async () => {
  const a = await party(['supplier']); expect((await pay('accounts', a, '6000.00')).status).toBe('posted'); expect((await pay('accounts', a, '4000.00')).status, 'exactly the limit').toBe('posted'); const over = await pay('accounts', a, '0.01'); expect(over).toMatchObject({ status: 'pending_approval', number: null }); expect((await pay('accounts', a, '9000.00', { businessDate: yesterday })).status, 'another day').toBe('posted'); expect((await pay('accounts', await party(['supplier']), '10000.00')).status, 'another supplier').toBe('posted');
  // One still waiting counts; once refused it doesn't.
  const b = await party(['supplier']), big = await pay('accounts', b, '10000.01'), small = await pay('accounts', b, '1.00'); expect([big.status, small.status]).toEqual(['pending_approval', 'pending_approval']); for (const p of [big, small]) expect(await decide('admin', 'supplier-payment', (await waits('supplier-payment', p.id))!, false)).toBe('rejected'); expect((await pay('accounts', b, '1.00')).status).toBe('posted'); expect(await stored(big.id)).toEqual({ status: 'draft', number: null });
  // A cancelled one doesn't count either.
  const c = await party(['supplier']), gone = await pay('accounts', c, '9000.00'); await call(api['accounts']!, 'post', `/payments/${gone.id}/cancel`, { id: gone.id, businessDate: today, reason: 'E2E: paid twice' }); expect((await pay('accounts', c, '9000.00')).status).toBe('posted');
  // Two at the same moment: never both past it.
  const d = await party(['supplier']), two = await Promise.all([pay('accounts', d, '6000.00'), pay('admin', d, '6000.00')]); say('two at once', two.map((x) => x.status)); expect(two.map((x) => x.status).sort()).toEqual(['pending_approval', 'posted']);
  // Money in is not limited by this, whoever it is from.
  const e = await party(['supplier', 'customer']); expect((await pay('accounts', e, '50000.00', { kind: 'receipt' })).status).toBe('posted'); expect((await pay('accounts', e, '10000.00')).status, 'a receipt never counts').toBe('posted');
});

test('1205-2 only the Owner approves; the Owner’s own goes at once; cash asks once', async () => {
  const a = await party(['supplier']), p = await pay('accounts', a, '25000.00'), q = (await waits('supplier-payment', p.id))!, said: Record<string, string> = {}; for (const role of (await builtInRoles()).map((x) => x.key).filter((k) => k !== 'owner')) said[role] = await decide(role, 'supplier-payment', q, true); say('approving it', said); for (const [role, s] of Object.entries(said)) expect(['forbidden', 'own_request'], `${role}: ${s}`).toContain(s); expect(await stored(p.id)).toEqual({ status: 'draft', number: null });
  expect(await decide('owner', 'supplier-payment', q, true)).toBe('approved'); const done = await stored(p.id); say('approved', done); expect(done['status']).toBe('posted'); expect(done['number']).toBeTruthy(); expect(await decide('owner', 'supplier-payment', q, true)).toBe('not_pending');
  const b = await party(['supplier']); expect((await pay('owner', b, '50000.00')).status).toBe('posted'); expect((await pay('accounts', b, '1.00')).status, 'the Owner’s own counts for the next').toBe('pending_approval');
  // Cash past both limits: one request, the Owner's.
  const c = await party(['supplier']), both = await pay('accounts', c, '10000.01', { accountId: cash }); expect(both.status).toBe('pending_approval'); expect([await waits('supplier-payment', both.id) !== undefined, await waits('cash-limit', both.id) !== undefined]).toEqual([true, false]); expect(await decide('owner', 'supplier-payment', (await waits('supplier-payment', both.id))!, true)).toBe('approved'); expect((await stored(both.id))['status']).toBe('posted');
  // The Owner's own cash past the cash limit waits, and the Owner may approve it.
  const own = await pay('owner', await party(['supplier']), '10000.01', { accountId: cash }); say('the Owner’s own cash past the cash limit', own); expect(own.status).toBe('pending_approval'); const cashAsk = (await waits('cash-limit', own.id))!; expect(await stored(own.id), 'nothing posts before it is decided').toEqual({ status: 'draft', number: null }); expect(await decide('owner', 'cash-limit', cashAsk, true), 'the Owner decides their own (D-041)').toBe('approved'); const after = await stored(own.id); say('the Owner’s own cash, approved by the Owner', after); expect(after['status']).toBe('posted'); expect(after['number']).toBeTruthy(); expect(await waits('supplier-payment', own.id), 'no second request').toBeUndefined();
  // An admin's own cash past the cash limit, to someone who is no supplier: still a second person's.
  const theirs = await pay('admin', await party(['customer']), '10000.01', { accountId: cash, kind: 'receipt' }); say('an admin’s own cash', theirs); if (theirs.status === 'pending_approval') { const q2 = (await waits('cash-limit', theirs.id))!; expect(await decide('admin', 'cash-limit', q2, true)).toBe('own_request'); expect(await decide('owner', 'cash-limit', q2, true)).toBe('approved'); }
  for (const role of ['owner', 'admin', 'accounts']) expect((await call<{ user: { owner: boolean } }>(api[role]!, 'get', '/me')).user.owner, role).toBe(role === 'owner');
});

test('1205-3 the limit is a setting', async ({ page }) => {
  const set = (value: string | null) => tried(api['admin']!, 'put', '/settings/accounts.supplier_limit', { key: 'accounts.supplier_limit', value, reason: 'E2E: the day’s limit' });
  try { expect(await set('20000.00')).toBe('ok'); const a = await party(['supplier']); expect((await pay('accounts', a, '20000.00')).status).toBe('posted'); expect((await pay('accounts', a, '0.01')).status).toBe('pending_approval'); say('a minus limit', await set('-5.00')); } finally { expect(await set(null)).toBe('ok'); }
  await as(page, 'admin'); await page.goto('/admin/settings'); const line = page.getByText('Paid to a supplier in a day', { exact: true }).first(); await expect(line).toBeVisible(); await expect(main(page)).toContainText('A supplier’s payments in a day past this, cash or not, wait for the Owner’s approval.'); await narrow(page);
});

test('1205-4 on screen: recorded by accounts, refused to an admin with the reason, posted by the Owner', async ({ page }) => {
  const NAME = `L screen supplier ${u}`; await party(['supplier'], NAME); await as(page, 'accounts'); await page.goto('/accounts/payments/new'); await page.getByRole('radio', { name: /^A payment/ }).check(); await page.getByRole('combobox', { name: 'Supplier' }).fill(NAME); await page.getByRole('option', { name: NAME, exact: true }).click(); await main(page).getByLabel('Date', { exact: true }).fill(today); await main(page).getByLabel('Amount', { exact: true }).fill('11800'); await main(page).getByLabel('Money account').selectOption({ label: BANK }); await btn(page, 'Record it').click(); await expect(main(page)).toContainText('is waiting for an owner’s approval'); say('once recorded', flat(await main(page).innerText()).slice(0, 400)); await narrow(page);
  const payment = String((await sql('select p.id from radcore.payments p join radcore.parties y on y.id = p.party_id where y.name = $1', [NAME]))[0]!['id']); await page.goto(`/accounts/payments/${payment}`); await expect(page.getByRole('heading', { level: 1 })).toBeVisible(); await page.waitForLoadState('networkidle'); say('its own page', flat(await main(page).innerText()).slice(0, 500)); await expect(main(page)).toContainText(/approv/i);
  const review = async (role: string) => { await as(page, role); await page.goto('/approvals'); await page.getByRole('row').filter({ hasText: NAME }).getByRole('button', { name: /^Review: / }).click(); };
  await review('admin'); await expect(page.getByText('Only the Owner can approve this payment.')).toBeVisible(); await expect(btn(page, 'Approve and post')).toHaveCount(0); await expect(btn(page, 'Reject')).toBeVisible(); say('an admin reads', flat(await main(page).innerText()).slice(0, 900)); await narrow(page); await showTheme(page, 'dark'); await expectAccessible(page); await showTheme(page, 'light'); await page.goto('/accounts/payments/approvals'); await expect(page.getByRole('heading', { level: 1 })).toBeVisible(); await page.waitForLoadState('networkidle'); await expect(main(page)).not.toContainText(NAME); say('the cash page reads', flat(await main(page).innerText()).slice(0, 400));
  await as(page, 'owner'); await page.goto('/'); await expect(page.getByRole('main')).toContainText('Supplier payments over the limit to approve'); await review('owner'); await expect(page.getByText('Only the Owner can approve this payment.')).toHaveCount(0); await btn(page, 'Approve and post').click(); await dialog(page).getByRole('button', { name: 'Approve and post' }).click(); await expect(dialog(page)).toHaveCount(0); await expect.poll(async () => (await stored(payment))['status']).toBe('posted'); await page.goto(`/accounts/payments/${payment}`); await expect(main(page)).toContainText(String((await stored(payment))['number']));
});
