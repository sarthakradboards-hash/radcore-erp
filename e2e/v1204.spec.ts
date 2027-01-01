// Test round only, never merged (radcore-erp#1204): the Owner may decide their own request (D-041). Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { formatMoney, indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { call, enc, main, narrow, seedSales, sql, today } from './o3.ts';
import { apiSignIn, changePerson, seedEmployee, seedPerson, seedRole } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] }, expectedStatuses: [403, 409, 422] });
test.describe.configure({ timeout: 300_000, mode: 'serial' });
const u = randomUUID().slice(0, 5).toUpperCase(), say = (what: string, v: unknown) => console.log(`O1204 ${what} => ${JSON.stringify(v)}`);
const ago = (n: number) => indiaDate(new Date(Date.now() - n * 86_400_000));
type Who = { id: string; api: APIRequestContext };
type Ask = { kind: string; id: string; hash: string };
const who: Record<string, Who> = {};
let s: Awaited<ReturnType<typeof seedSales>>, cash = '';

async function ask(r: APIRequestContext, path: string, data: object): Promise<string> {
  const res = await r.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), 'sec-fetch-site': 'same-origin' } });
  if (res.status() === 200) return 'ok';
  const text = await res.text();
  return /^\{"code":"([a-z_]+)"/.exec(text)?.[1] ?? `${res.status()} ${text.slice(0, 160)}`;
}
const find = async (r: APIRequestContext, kind: string, recordId: string): Promise<Ask> => {
  const { items } = await call<{ items: { id: string; recordId: string }[] }>(r, 'get', `/approvals/${kind}?input=${enc({ filter: {}, limit: 100 })}`);
  const id = items.find((x) => x.recordId === recordId)!.id;
  return { kind, id, hash: (await call<{ versionHash: string }>(r, 'get', `/approvals/${kind}/${id}?input=${enc({ id })}`)).versionHash };
};
const decide = (r: APIRequestContext, a: Ask, decision: 'approve' | 'reject' = 'approve') =>
  ask(r, `/approvals/${a.kind}/${a.id}/decision`, decision === 'approve' ? { id: a.id, decision, versionHash: a.hash } : { id: a.id, decision, reason: 'E2E: no' });
const row = async (id: string) => (await sql('select status, requested_by, decided_by from radcore.approvals where id = $1', [id]))[0]!;
let n = 0;
/** Cash past the day's limit, which waits for approval. */
const receipt = async (r: APIRequestContext) => {
  const amount = `${210_000 + ++n}.00`;
  const p = await call<{ id: string; status: string }>(r, 'post', '/payments', { kind: 'receipt', partyId: s.otherId, businessDate: today, accountId: cash, amount, reference: `OWN-${u}-${n}` });
  expect(p.status).toBe('pending_approval');
  return { id: p.id, amount };
};
const status = async (id: string) => (await call<{ status: string }>(who['admin']!.api, 'get', `/payments/${id}?input=${enc({ id })}`)).status;
const enter = async (page: Page, k: string) => changePerson(page, (await who[k]!.api.storageState()).cookies);
const person = async (baseURL: string, key: string, role: string) => {
  const p = await seedPerson(role, { name: `Own ${key} ${u}` });
  who[key] = { id: p.id, api: await apiSignIn(baseURL, p.email) };
};

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  s = await seedSales(browser, baseURL!);
  const grants = (await sql(`select permission from radcore.role_grants where role = 'owner' order by 1`)).map((x) => String(x['permission']));
  say('what the Owner holds', grants);
  await seedRole('owner_copy_own', 'Owner, copied', grants);
  for (const [k, role] of [['owner', 'owner'], ['owner2', 'owner'], ['admin', 'admin'], ['admin2', 'admin'], ['copy', 'owner_copy_own'], ['late', 'admin'], ['left', 'owner']] as const) await person(baseURL!, k, role);
  cash = (await call<{ items: { id: string; cash: boolean }[] }>(who['admin']!.api, 'get', `/money-accounts?input=${enc({})}`)).items.find((a) => a.cash)!.id;
});
test.afterAll(async () => { for (const x of Object.values(who)) await x.api.dispose(); });

test('1204-1 the Owner approves one of their own requests and rejects another, on the screens', async ({ page }) => {
  const own = who['owner']!, yes = await receipt(own.api), no = await receipt(own.api);
  const [a, b] = [await find(own.api, 'cash-limit', yes.id), await find(own.api, 'cash-limit', no.id)];
  await enter(page, 'owner');
  await page.goto('/accounts/payments/approvals');
  say('the payment approvals page says', await main(page).locator('h1 + p').innerText());
  const open = async (amount: string, rows = main(page).locator('tbody tr')) => {
    await expect(rows.filter({ hasText: `Own owner ${u}` }).first()).toBeVisible();
    for (const x of await rows.filter({ hasText: `Own owner ${u}` }).getByRole('button', { name: /^Review/ }).all()) {
      await x.click();
      const shown = main(page).getByText(formatMoney(amount), { exact: true }).first();
      if (await shown.waitFor({ timeout: 4_000 }).then(() => true, () => false)) return;
    }
    throw new Error(`no request of ${amount}`);
  };
  await open(yes.amount);
  await narrow(page);
  await page.getByRole('button', { name: 'Approve and post' }).first().click();
  const d = page.getByRole('dialog').or(page.getByRole('alertdialog'));
  await expect(d).toContainText('Approve this payment?');
  await d.getByRole('button', { name: 'Approve and post' }).click();
  await expect(d).toHaveCount(0);
  await expect.poll(() => status(yes.id)).toBe('posted');
  expect(await row(a.id)).toEqual({ status: 'approved', requested_by: `user:${own.id}`, decided_by: `user:${own.id}` });
  // The other from the page of everything that waits.
  await page.goto('/approvals');
  await open(no.amount);
  await page.getByRole('button', { name: 'Reject', exact: true }).first().click();
  await d.getByRole('textbox').fill('E2E: not needed');
  await d.getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(d).toHaveCount(0);
  await expect.poll(async () => (await row(b.id))['status']).toBe('rejected');
  expect(await row(b.id)).toMatchObject({ requested_by: `user:${own.id}`, decided_by: `user:${own.id}` });
  expect(await status(no.id)).not.toBe('posted');
  // Decided once only.
  expect([await decide(own.api, a), await decide(own.api, a, 'reject'), await decide(own.api, b)]).toEqual(['not_pending', 'not_pending', 'not_pending']);
  // The record's history names the same person as asker and decider.
  await page.goto(`/accounts/payments/${yes.id}`);
  await expect(main(page)).toContainText(formatMoney(yes.amount));
  say('the posted receipt', (await main(page).innerText()).replace(/\s+/g, ' ').slice(0, 900));
  say('the payments page’s first line', await page.goto('/accounts/payments/approvals').then(() => main(page).locator('h1 + p').innerText()));
  for (const p of ['/purchases/approvals', '/purchases/bills/approvals']) { await page.goto(p); await expect(main(page)).toContainText('oldest first'); await expect(main(page)).not.toContainText('your own'); }
});

test('1204-2 everyone else still needs a second person', async ({ page }) => {
  const told: Record<string, unknown> = {};
  const mine: Record<string, { pay: string; a: Ask }> = {};
  for (const k of ['admin', 'copy', 'late', 'left', 'owner']) { const p = await receipt(who[k]!.api); mine[k] = { pay: p.id, a: await find(who['admin2']!.api, 'cash-limit', p.id) }; }
  for (const k of ['admin', 'copy']) told[k] = [await decide(who[k]!.api, mine[k]!.a), await decide(who[k]!.api, mine[k]!.a, 'reject')];
  // Made Owner after asking; and an Owner who asked and then lost the role.
  await sql(`update radcore.users set role = 'owner', role_since = clock_timestamp() where id = $1`, [who['late']!.id]);
  await sql(`update radcore.users set role = 'admin', role_since = clock_timestamp() where id = $1`, [who['left']!.id]);
  for (const k of ['late', 'left']) told[k] = [await decide(who[k]!.api, mine[k]!.a), await decide(who[k]!.api, mine[k]!.a, 'reject')];
  say('deciding one’s own', told);
  for (const [k, v] of Object.entries(told)) expect.soft(v, k).toEqual(['own_request', 'own_request']);
  // What the new Owner asks from now on is theirs to decide.
  const next = await receipt(who['late']!.api);
  expect(await decide(who['late']!.api, await find(who['late']!.api, 'cash-limit', next.id))).toBe('ok');
  // The admin is told so on the screen, and nothing is posted.
  await enter(page, 'admin');
  await page.goto('/accounts/payments/approvals');
  const row1 = main(page).locator('tbody tr').filter({ hasText: `Own admin ${u}` });
  await row1.getByRole('button', { name: /^Review/ }).click();
  await page.getByRole('button', { name: 'Approve and post' }).first().click();
  const d = page.getByRole('dialog').or(page.getByRole('alertdialog'));
  await d.getByRole('button', { name: 'Approve and post' }).click();
  await expect(d).toContainText('You asked for this, so someone else decides it.');
  for (const k of ['admin', 'copy', 'late', 'left']) expect(await status(mine[k]!.pay), k).toBe('pending_approval');
  // Two people, as before: an Owner decides an admin's, another Owner an Owner's, an admin an Owner's.
  expect([await decide(who['owner']!.api, mine['admin']!.a), await decide(who['owner2']!.api, mine['owner']!.a), await decide(who['admin2']!.api, mine['left']!.a), await decide(who['admin2']!.api, mine['late']!.a), await decide(who['owner']!.api, mine['copy']!.a)]).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
  // The database refuses it for anyone else, whatever wrote it.
  const last = await find(who['admin2']!.api, 'cash-limit', (await receipt(who['admin']!.api)).id);
  const direct = await sql(`update radcore.approvals set status = 'approved', decided_by = requested_by, decided_at = now() where id = $1`, [last.id]).then(() => 'written', (e: unknown) => String(e));
  say('written past the app', direct); expect(direct).toContain('only the Owner decides their own request');
  expect(await decide(who['admin2']!.api, last, 'reject')).toBe('ok');
});

test('1204-3 pay and closed books still need two, the Owner too', async () => {
  const a = who['admin']!.api, own = who['owner']!, other = who['owner2']!;
  const employeeId = await seedEmployee(await seedPerson('sales', { name: `Own worker ${u}` }));
  const salary = (await call<{ id: string }>(a, 'post', '/payroll/salaries', { employeeId, fromDate: today, basic: '20000.00', hra: '5000.00', otherAllowances: '0.00', pfOnFullBasic: false })).id;
  const bank = (await call<{ id: string }>(a, 'post', '/payroll/bank-accounts', { employeeId, fromDate: today, holder: `Own worker ${u}`, accountNumber: '123456789012', ifsc: 'SBIN0001234' })).id;
  // Closed books: every year before this one closed, then the Owner asks to reopen the latest.
  await openYearFor('2026-03-15');
  type Books = { lockedThrough: string | null; years: { start: string; closed: object | null }[]; checklist: string[] };
  const books = () => call<Books>(own.api, 'get', `/books/period?input=${enc({})}`);
  const before = await books(), thisYear = today.slice(5) < '04-01' ? `${Number(today.slice(0, 4)) - 1}-04-01` : `${today.slice(0, 4)}-04-01`;
  say('the books before', before);
  await call(own.api, 'post', '/books/period/lock', { through: ago(40), was: before.lockedThrough, reason: 'E2E: lock' });
  for (const y of before.years.filter((x) => x.closed === null && x.start < thisYear).map((x) => x.start).sort())
    await call(own.api, 'post', `/books/years/${y}/close`, { start: y, ticks: before.checklist, reason: 'E2E: close' });
  const latest = before.years.map((x) => x.start).filter((x) => x < thisYear).sort().at(-1)!, closedNow = async () => (await books()).years.find((x) => x.start === latest)!.closed !== null;
  expect(await closedNow()).toBe(true);
  await call(own.api, 'post', '/books/period/unlock-requests', { kind: 'reopen_year', through: `${Number(latest.slice(0, 4)) + 1}-03-30`, reason: 'E2E: reopen' });
  // A return filed: last month's GSTR-1, which the Owner then asks to undo.
  const month = indiaDate(new Date(Date.parse(`${today.slice(0, 7)}-01T00:00:00Z`) - 86_400_000)).slice(0, 7);
  await sql(`insert into radcore.settings (key, value) values ('gst.filing_start', $1::jsonb) on conflict (key) do update set value = excluded.value`, [JSON.stringify(month)]);
  const files = (await sql(`select role from radcore.role_grants where permission = 'gst:file' and role in ('owner', 'admin')`)).map((x) => x['role']), filer = files.includes('owner') ? own.api : a;
  say('who of the two may file', files);
  const filing = (await call<{ id: string }>(filer, 'post', '/gst/filings', { return: 'gstr1', month, arn: `AA27${u}001`, filedOn: today })).id;
  await call(filer, 'post', `/gst/filings/${filing}/undo-requests`, { id: filing, reason: 'E2E: undo' });
  const undone = async () => (await call<{ items: { id: string; undone: boolean }[] }>(filer, 'get', `/gst/filings?input=${enc({ filter: {}, limit: 100 })}`)).items.find((x) => x.id === filing)!.undone;
  const only = async (kind: string) => { const { items } = await call<{ items: { recordId: string }[] }>(own.api, 'get', `/approvals/${kind}?input=${enc({ filter: {}, limit: 100 })}`); expect(items, kind).toHaveLength(1); return find(own.api, kind, items[0]!.recordId); };
  const asks = [await find(own.api, 'salary-change', salary), await find(own.api, 'bank-change', bank), await only('period-unlock'), await only('gst-filing-undo')];
  for (const x of asks) {
    // Made the Owner's own request by hand where the Owner may not ask for it themselves.
    say(`${x.kind} asked by the Owner`, (await row(x.id))['requested_by'] === `user:${own.id}`);
    await sql('update radcore.approvals set requested_by = $2 where id = $1', [x.id, `user:${own.id}`], true);
    const got = [await decide(own.api, x), await decide(own.api, x, 'reject')];
    say(`the Owner’s own ${x.kind}`, got);
    expect.soft(got, x.kind).toEqual(['own_request', 'own_request']);
    expect.soft((await row(x.id))['status']).toBe('pending');
    const direct = await sql(`update radcore.approvals set status = 'approved', decided_by = requested_by, decided_at = now() where id = $1`, [x.id]).then(() => 'written', (e: unknown) => String(e));
    expect.soft(direct, `${x.kind}, written past the app`).toContain('only the Owner decides their own request');
    expect(await decide(other.api, x), `${x.kind}, by another Owner`).toBe('ok');
  }
  expect([await closedNow(), await undone()], 'reopened and undone by the second person').toEqual([false, true]);
});

test('1204-4 another kind: a credit note the Owner wrote', async () => {
  const o = who['owner']!.api, grants = (await sql(`select permission from radcore.role_grants where role = 'owner' and permission in ('credit_notes:write', 'credit_notes:approve')`)).map((x) => x['permission']);
  say('credit note keys', grants);
  const inv = await call<{ lines: { id: string }[] }>(o, 'get', `/sales/invoices/${s.open.id}?input=${enc({ id: s.open.id })}`);
  const write = grants.includes('credit_notes:write') ? o : who['admin']!.api;
  const note = (await call<{ id: string }>(write, 'post', '/sales/credit-notes', { invoiceId: s.open.id, kind: 'value', businessDate: today, locationId: null, reason: 'E2E: price agreed lower', refund: null, lines: [{ invoiceLineId: inv.lines[0]!.id, taxable: '10.00' }] })).id;
  const sent = await ask(write, `/sales/credit-notes/${note}/approval`, { id: note });
  say('sent for approval', sent);
  expect(sent).toBe('ok');
  expect(await decide(o, await find(o, 'credit-note', note))).toBe('ok');
  expect((await call<{ status: string }>(o, 'get', `/sales/credit-notes/${note}?input=${enc({ id: note })}`)).status).toBe('posted');
});
