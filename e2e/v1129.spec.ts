// Test round only, never merged (radcore-erp#1129): HR sees salaries, proposes and prepares, and never approves (D-109). Made-up people and figures.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { btn, call, enc, main, narrow, sql } from './o3.ts';
import { apiSignIn, builtInRoles, changePerson, lastMonth, seedBooksOpen, seedEmployee, seedPaidEmployee, seedPayrollReset, seedPerson, seedSetting, seedStatutoryConfirmed, seedUnconfirmedEmployee, type Person } from './people.ts';
import { monthText } from '../apps/web/lib/month.ts';

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] } });
test.describe.configure({ mode: 'serial', timeout: 300_000 });
const u = randomUUID().slice(0, 5).toUpperCase(), MONTH = lastMonth(), SAID = monthText(MONTH), ACCOUNT = '987654321012';
const say = (what: string, v: unknown) => console.log(`O1129 ${what} => ${JSON.stringify(v)}`);
let hr: Person, adm: Person, own: Person, h: APIRequestContext, a: APIRequestContext, o: APIRequestContext, one = '', hrs = '', salary = '', bank = '', month = '';
/** 'ok', or the refusal's code. */
async function ask(r: APIRequestContext, method: 'get' | 'post', path: string, data: object = {}): Promise<string> {
  const res = method === 'get' ? await r.get(`/api${path}?input=${enc(data)}`) : await r.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID() } }); if (res.status() === 200) return 'ok';
  const text = await res.text(); return /^\{"code":"([a-z_]+)"/.exec(text)?.[1] ?? `${res.status()} ${text.slice(0, 160)}`;
}
const enter = async (page: Page, r: APIRequestContext) => changePerson(page, (await r.storageState()).cookies);
const KINDS = ['salary-change', 'bank-change', 'payroll-month'] as const;
const waiting = async (kind: string, recordId: string) => (await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/${kind}?input=${enc({ filter: {}, limit: 100 })}`)).items.find((x) => x.recordId === recordId)!.id;
const shown = async (kind: string, id: string) => (await call<{ versionHash: string }>(o, 'get', `/approvals/${kind}/${id}?input=${enc({ id })}`)).versionHash;
const decide = (r: APIRequestContext, kind: string, id: string, versionHash: string, decision = 'approve') => ask(r, 'post', `/approvals/${kind}/${id}/decision`, { id, decision, versionHash, ...(decision === 'reject' ? { note: 'E2E: no', reason: 'E2E: no' } : {}) });
const pay = (employeeId: string, basic: string, fromDate: string) => ({ employeeId, fromDate, basic, hra: '0.00', otherAllowances: '0.00', pfOnFullBasic: false });
const account = (employeeId: string, accountNumber: string, fromDate: string) => ({ employeeId, fromDate, holder: 'E2E Holder', accountNumber, ifsc: 'SBIN0001234' });
const figures = (r: APIRequestContext, id: string) => call<{ salaries: { id: string; basic: unknown; status: string }[]; banks: { id: string; status: string }[] }>(r, 'get', `/payroll/employees/${id}/pay?input=${enc({ id })}`);

test.beforeAll(async ({ baseURL }) => {
  await seedPayrollReset(MONTH); hr = await seedPerson('hr', { name: `Y hr ${u}` }); adm = await seedPerson('admin', { name: `Y admin ${u}` }); own = await seedPerson('owner', { name: `Y owner ${u}` });
  h = await apiSignIn(baseURL!, hr.email); a = await apiSignIn(baseURL!, adm.email); o = await apiSignIn(baseURL!, own.email);
  one = await seedPaidEmployee(await seedPerson('stores', { name: `Y one ${u}` }), '31000.00', MONTH); hrs = await seedPaidEmployee(hr, '15500.00', MONTH); await seedSetting('hr.rules_confirmed', true); await seedStatutoryConfirmed(); await seedBooksOpen(MONTH);
});
test.afterAll(async () => { await seedPayrollReset(MONTH); for (const r of [h, a, o]) await r.dispose(); });

test('1129-1 HR sees the figures and proposes on the page, but not for themselves, and can’t approve anything by any way in', async ({ page }) => {
  await enter(page, h); await page.goto(`/hr/employees/${one}`); const salaries = page.getByRole('table', { name: 'Salary' }), banks = page.getByRole('table', { name: 'Bank account' }); await expect(salaries).toContainText('31,000.00');
  await btn(page, 'Change salary').click(); let d = page.getByRole('dialog'); await d.getByLabel('From').fill('2027-03-01'); await d.getByLabel('Basic', { exact: true }).fill('32000'); await d.getByRole('button', { name: 'Send for approval' }).click(); await expect(salaries.getByRole('row').filter({ hasText: '32,000.00' })).toContainText('Waiting for approval');
  await btn(page, 'Change bank account').click(); d = page.getByRole('dialog'); await d.getByLabel('From').fill('2027-03-01'); await d.getByLabel('Account number').fill(ACCOUNT); await d.getByLabel('IFSC').fill('SBIN0001234'); await d.getByRole('button', { name: 'Send for approval' }).click(); await expect(banks.getByRole('row').filter({ hasText: 'Ends 1012' })).toContainText('Waiting for approval');
  await banks.getByRole('button', { name: 'Show the account ending 1012' }).click(); await expect(banks).toContainText(ACCOUNT); await narrow(page);
  const f = await figures(h, one); salary = f.salaries.find((x) => x.status === 'pending')!.id; bank = f.banks.find((x) => x.status === 'pending')!.id;
  // Nothing to approve: no link in the menu, and the page says so and lists nothing.
  await page.goto('/hr/pay-approvals'); await expect(main(page)).toContainText('You can’t approve pay changes.'); await expect(main(page).getByRole('table')).toHaveCount(0); await expect(page.locator('nav a[href="/hr/pay-approvals"]')).toHaveCount(0); await page.goto('/hr/payroll'); await expect(page.getByRole('table', { name: 'Payroll months' })).toBeVisible(); await expect(page.locator('nav a[href="/hr/pay-approvals"]')).toHaveCount(0); say('links to approvals on HR’s payroll page', await main(page).locator('a[href="/hr/pay-approvals"]').allInnerTexts());
  // The same, asked of the server: lists, counts, one request, and decisions both ways.
  const s = await waiting('salary-change', salary), b = await waiting('bank-change', bank), sv = await shown('salary-change', s), bv = await shown('bank-change', b); const no: Record<string, string> = {};
  for (const k of KINDS) { no[`list ${k}`] = await ask(h, 'get', `/approvals/${k}`, { filter: {}, limit: 100 }); no[`count ${k}`] = await ask(h, 'get', `/approval-counts/${k}`); }
  for (const [k, id, v] of [['salary-change', s, sv], ['bank-change', b, bv]] as const) { no[`open ${k}`] = await ask(h, 'get', `/approvals/${k}/${id}`, { id }); for (const w of ['approve', 'reject']) no[`${w} ${k}`] = await decide(h, k, id, v, w); }
  say('HR is told', no); expect(new Set(Object.values(no))).toEqual(new Set(['forbidden']));
  // Their own pay, either way; nothing is written.
  expect([await ask(h, 'post', '/payroll/salaries', pay(hrs, '99000.00', '2027-03-01')), await ask(h, 'post', '/payroll/bank-accounts', account(hrs, '111122223333', '2027-03-01'))]).toEqual(['own_pay', 'own_pay']); expect((await figures(h, hrs)).salaries.length).toBe(1); expect((await figures(h, hrs)).banks.length).toBe(0);
  await page.goto(`/hr/employees/${hrs}`); await expect(page.getByRole('table', { name: 'Salary' })).toContainText('15,500.00');
  // Another HR person doesn't approve it either; the admin does, and the owner the account; neither approves what they sent themselves.
  const mine = (await call<{ id: string }>(a, 'post', '/payroll/salaries', pay(one, '33000.00', '2027-04-01'))).id, m = await waiting('salary-change', mine), mv = await shown('salary-change', m); expect([await decide(h, 'salary-change', m, mv), await decide(a, 'salary-change', m, mv)]).toEqual(['forbidden', 'own_request']); expect(await decide(o, 'salary-change', m, mv, 'reject')).toBe('ok');
  // An admin can't approve a change to their own pay that the owner sent, and can reject it.
  const adms = await seedEmployee(adm), sent = (await call<{ id: string }>(o, 'post', '/payroll/salaries', pay(adms, '41000.00', '2027-04-01'))).id, x = await waiting('salary-change', sent), xv = await shown('salary-change', x); expect([await decide(a, 'salary-change', x, xv), await decide(a, 'salary-change', x, xv, 'reject')]).toEqual(['own_pay', 'ok']);
  expect([await decide(a, 'salary-change', s, sv), await decide(o, 'bank-change', b, bv)]).toEqual(['ok', 'ok']); const now = await figures(h, one); expect(now.salaries.find((x) => x.id === salary)!.status).toBe('approved'); expect(now.banks.find((x) => x.id === bank)!.status).toBe('approved'); expect(now.salaries.find((x) => x.id === mine)!.status).toBe('rejected');
});

test('1129-2 HR prepares the month; what they added for themselves is shown to the approver; the rest of payroll is refused', async ({ page }) => {
  await enter(page, h); await page.goto('/hr/payroll'); await expect(page.getByRole('table', { name: 'Payroll months' })).toBeVisible(); await page.getByLabel('Month', { exact: true }).fill(MONTH); await btn(page, 'Prepare the month').click(); const slips = page.getByRole('table', { name: `Payslips for ${SAID}` }); await expect(slips.getByRole('row').filter({ hasText: `Y one ${u}` })).toContainText('29,200.00'); await narrow(page);
  month = (await call<{ id: string }>(h, 'post', '/payroll/months', { month: MONTH, inputs: [{ employeeId: hrs, tds: '0.00', adjustment: '5000.00', reason: 'E2E: festival bonus' }] })).id;
  const id = await waiting('payroll-month', month), v = await shown('payroll-month', id), someone = await seedUnconfirmedEmployee(`Y unconfirmed ${u}`, `y-${u.toLowerCase()}@example.in`), acc = (await call<{ items: { id: string }[] }>(a, 'get', `/money-accounts?input=${enc({})}`)).items[0]!.id; const no: Record<string, string> = {};
  for (const w of ['approve', 'reject']) no[`${w} the month`] = await decide(h, 'payroll-month', id, v, w); no['open the month’s request'] = await ask(h, 'get', `/approvals/payroll-month/${id}`, { id });
  // Then the approver, on the page.
  await enter(page, o); await page.goto('/hr/pay-approvals'); await page.getByRole('table', { name: 'Payroll months waiting' }).getByRole('button', { name: new RegExp(`by Y hr ${u}`) }).click(); const facts = page.locator('dl[aria-label="The change"]').filter({ hasText: `Y hr ${u}` }); await expect(facts).toContainText('adjustment ₹5,000.00 (E2E: festival bonus)'); say('the approver reads', (await facts.innerText()).replace(/\s+/g, ' ').slice(0, 400)); await expect(facts.locator('dd').filter({ hasText: '29,200.00' })).not.toContainText('adjustment'); await narrow(page);
  await btn(page, 'Approve').click(); await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click(); await expect(page.getByText('Approved.', { exact: true })).toBeVisible();
  // What's left of payroll, for HR.
  await enter(page, h); await page.goto('/hr/payroll'); await expect(page.getByRole('table', { name: 'Payroll months' }).getByRole('row').filter({ hasText: SAID })).toContainText('Approved'); await expect(page.getByRole('button', { name: /reopen/i })).toHaveCount(0);
  no['reopen'] = await ask(h, 'post', `/payroll/months/${month}/reopen`, { id: month, reason: 'E2E: again' }); no['pay'] = await ask(h, 'post', `/payroll/months/${month}/payments`, { id: month, accountId: acc }); no['advance'] = await ask(h, 'post', '/payroll/advances', { employeeId: one, amount: '100.00', perMonth: '50.00', accountId: acc });
  no['dues'] = await ask(h, 'get', '/payroll/statutory-dues'); no['rates'] = await ask(h, 'get', '/payroll/statutory'); no['confirm address'] = await ask(h, 'post', `/payroll/employees/${someone}/payslip-email/confirm`, { id: someone, address: `y-${u.toLowerCase()}@example.in` });
  say('HR is told', no); expect(new Set(Object.values(no))).toEqual(new Set(['forbidden'])); expect([await ask(h, 'get', `/payroll/employees/${someone}/payslip-address`, { id: someone }), await ask(h, 'get', `/payroll/months/${month}/bank-list`, { id: month })]).toEqual(['ok', 'ok']);
  await page.goto('/hr/payroll-payments'); say('HR at payroll payments', (await main(page).innerText()).replace(/\s+/g, ' ').slice(0, 200)); await expect(main(page).getByRole('button', { name: /Pay what/ })).toHaveCount(0);
});

test('1129-3 nobody else gains by it: the other roles see no figure and propose nothing, and a copy of HR gets no pay keys', async ({ baseURL }) => {
  for (const k of (await builtInRoles()).map((x) => x.key).filter((x) => !['admin', 'owner', 'hr'].includes(x))) {
    const r = await apiSignIn(baseURL!, (await seedPerson(k, { name: `Y try ${k.replaceAll('_', '-')} ${u}` })).email), res = await r.get(`/api/payroll/employees/${one}/pay?input=${enc({ id: one })}`), text = await res.text(); expect(text, k).not.toMatch(/31000|32000|1012|E2E Holder/);
    const got = [await ask(r, 'post', '/payroll/salaries', pay(one, '1.00', '2027-05-01')), await ask(r, 'post', '/payroll/bank-accounts', account(one, '123456789', '2027-05-01')), await ask(r, 'post', '/payroll/months', { month: MONTH }), await ask(r, 'get', `/payroll/months/${month}`, { id: month }), await ask(r, 'get', `/payroll/bank-accounts/${bank}`, { id: bank }), await ask(r, 'get', '/approvals/salary-change', { filter: {}, limit: 10 })]; say(`${k}: the pay page answers ${res.status()}, the rest`, [...new Set(got)]); expect(new Set(got), k).toEqual(new Set(['forbidden'])); await r.dispose();
  }
  const copy = await call<{ key: string; droppedKeys: string[] }>(a, 'post', '/admin/roles', { name: `Y copy ${u}`, description: 'E2E', copyFrom: 'hr', reason: 'E2E: a copy' }); say('not copied from HR', copy.droppedKeys); expect(copy.droppedKeys).toEqual(expect.arrayContaining(['pay:read', 'pay:write']));
  const grants = (await sql('select role, permission from radcore.role_grants where permission like $1 or permission like $2', ['pay:%', 'payroll:%'])).map((x) => `${String(x['role'])} ${String(x['permission'])}`).toSorted(); say('who holds the pay keys', grants); expect(grants.filter((x) => x.startsWith('hr '))).toEqual(['hr pay:read', 'hr pay:write']); expect(grants.filter((x) => !/^(admin|owner|hr|accounts) /.test(x))).toEqual([]);
});
