// Test round only, never merged (RAD-278, payroll part). Made-up data.
import { randomBytes, randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { apiSession, changePerson, seedBooksOpen, seedEmployee, seedPaidEmployee, seedPayrollReset, seedPerson, seedSetting, seedStatutoryConfirmed, withDb, type Person } from './people.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });
test.use({ expectedStatuses: [403, 409, 422] });

const say = (what: string, v: unknown) => { console.log(`OCf ${what}: ${typeof v === 'string' ? v : JSON.stringify(v)}`); };
const R = randomBytes(3).toString('hex').toUpperCase();
const MONTHS = { one: '2025-06', two: '2025-07', other: '2025-08', owners: '2025-09', three: '2025-10', race: '2025-11' } as const;
const SAID: Record<string, string> = {};
let maker: Person; let owner: Person; let second: Person; let idle: Person; let books: Person;
const staff: string[] = [];
const only = (n: number) => withDb(async (db) => {
  await db.query('update radcore.employees set active = false');
  await db.query('update radcore.employees set active = true where id = any($1::uuid[])', [staff.slice(0, n)]);
});

async function as(page: Page, baseURL: string, who: Person): Promise<void> {
  const a = await apiSession(baseURL, who.email);
  await changePerson(page, (await a.storageState()).cookies);
  await a.dispose();
}
type Row = { id: string; month: string; status: string; ownerMayPay: boolean; count: number; total: string | null };
async function call(baseURL: string, who: Person, method: 'GET' | 'POST', path: string, data?: object): Promise<{ status: number; body: Record<string, unknown> }> {
  const a = await apiSession(baseURL, who.email);
  const r = method === 'GET' ? await a.get(`/api${path}`) : await a.post(`/api${path}`, { headers: { 'idempotency-key': randomUUID() }, data: data ?? {} });
  const body = await r.json().catch(() => ({})) as Record<string, unknown>;
  await a.dispose();
  return { status: r.status(), body };
}
const row = async (baseURL: string, who: Person, month: string) =>
  ((await call(baseURL, who, 'GET', `/payroll/months?input=${encodeURIComponent('{}')}`)).body['items'] as Row[]).find((m) => m.month === month)!;
const cash = () => withDb(async (db) => (await db.query<{ id: string }>(`select id from radcore.accounts where name = 'Cash' limit 1`)).rows[0]!.id);
async function prepare(baseURL: string, who: Person, month: string): Promise<string> {
  const r = await call(baseURL, who, 'POST', '/payroll/months', { month });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body['id'] as string;
}
async function approve(baseURL: string, who: Person, id: string): Promise<void> {
  const shown = await call(baseURL, who, 'GET', `/approvals/payroll-month/${id}?input=${encodeURIComponent(JSON.stringify({ id }))}`);
  const r = await call(baseURL, who, 'POST', `/approvals/payroll-month/${id}/decision`, { id, decision: 'approve', versionHash: shown.body['versionHash'] });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}
const months = (page: Page) => page.getByRole('table', { name: 'Payroll months' });
const payButton = (page: Page, month: string) => page.getByRole('button', { name: `Pay what’s left for ${SAID[month]}` });
async function onPayroll(page: Page, baseURL: string, who: Person, month: string): Promise<void> {
  await as(page, baseURL, who);
  await page.goto('/hr/payroll');
  await expect(months(page).getByRole('row', { name: new RegExp(SAID[month]!) })).toBeVisible();
}
const noSideways = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

test.beforeAll(async () => {
  const { monthText } = await import('../apps/web/lib/month.ts');
  for (const m of Object.values(MONTHS)) { SAID[m] = monthText(m); await seedPayrollReset(m); }
  maker = await seedPerson('admin', { name: `Maker ${R}` });
  second = await seedPerson('admin', { name: `Second Admin ${R}` });
  idle = await seedPerson('admin', { name: `Idle Admin ${R}` });
  owner = await seedPerson('owner', { name: `Owner ${R}` });
  books = await seedPerson('accounts', { name: `Books ${R}` });
  for (const n of ['One', 'Two', 'Three']) staff.push(await seedPaidEmployee(await seedPerson('stores', { name: `Staff ${n} ${R}` }), '31000.00', MONTHS.one));
  await withDb(async (db) => { await db.query(`insert into radcore.attendance_days (employee_id, day, status, source)
    select e, d::date, 'present', 'hr' from unnest($1::uuid[]) e, generate_series('2025-07-01'::date, '2025-11-30'::date, interval '1 day') d`, [staff]); });
  await seedSetting('hr.rules_confirmed', true);
  await seedStatutoryConfirmed();
  await seedBooksOpen(MONTHS.one);
});

for (const [n, month, people] of [[1, MONTHS.one, '1 person'], [2, MONTHS.two, '2 people']] as const) {
  test(`P${n}: the Owner approves and pays a month of ${people} on the Payroll page`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await only(n);
    await onlyPrepared(page, baseURL!, month);
    const before = await row(baseURL!, maker, month);
    expect(before.count).toBe(n);

    await as(page, baseURL!, owner);
    await page.goto('/hr/pay-approvals');
    const waiting = page.getByRole('table', { name: 'Payroll months waiting' });
    await expect(waiting).toContainText(`${SAID[month]} · ${people} · ₹`);
    say(`P${n} approvals row`, (await waiting.getByRole('row').nth(1).innerText()).replace(/\s+/g, ' '));
    await noSideways(page);
    await waiting.getByRole('button', { name: /^Review change/ }).click();
    await page.getByRole('button', { name: 'Approve and post', exact: true }).click();
    await page.getByRole('dialog', { name: 'Approve and post this payroll month?' }).getByRole('button', { name: 'Approve and post' }).click();
    await expect(page.getByText('Approved.', { exact: true })).toBeVisible();

    // Nobody else is offered it: the preparer, an admin who did neither, and Accounts.
    for (const who of [maker, idle, books]) {
      await onPayroll(page, baseURL!, who, month);
      await expect(months(page).getByRole('row', { name: new RegExp(`${SAID[month]}.*Approved`) })).toBeVisible();
      await expect(payButton(page, month)).toHaveCount(0);
      const no = await call(baseURL!, who, 'POST', `/payroll/months/${before.id}/owner-payment`, { id: before.id, accountId: await cash() });
      say(`P${n} direct as ${who.role}`, [no.status, no.body['code']]);
      expect(no.status).toBeGreaterThanOrEqual(403);
    }

    await onPayroll(page, baseURL!, owner, month);
    await noSideways(page);
    await payButton(page, month).focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: `Pay ${SAID[month]}` });
    await expect(dialog).toContainText(n === 1 ? '1 payslip, ₹' : '2 payslips, ₹');
    say(`P${n} dialog`, (await dialog.innerText()).replace(/\s+/g, ' '));
    await dialog.getByRole('button', { name: 'Pay what’s left' }).click();
    await expect(dialog).toContainText('Choose where to pay from');
    await dialog.getByLabel('Pay from').selectOption({ label: 'Cash' });
    await noSideways(page);
    await dialog.getByRole('button', { name: 'Pay what’s left' }).click();
    await expect(months(page).getByRole('row', { name: new RegExp(`${SAID[month]}.*Paid`) })).toBeVisible();
    await expect(payButton(page, month)).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    const batch = await withDb(async (db) => (await db.query<{ count: number; total: string }>('select count, total from radcore.payroll_batches where month_id = $1', [before.id])).rows);
    expect(batch).toHaveLength(1);
    expect(Number(batch[0]!.count)).toBe(n);
    expect(Number(batch[0]!.total)).toBe(Number(before.total));
  });
}

/** The maker prepares the month on the page itself. */
async function onlyPrepared(page: Page, baseURL: string, month: string): Promise<void> {
  await as(page, baseURL, maker);
  await page.goto('/hr/payroll');
  await expect(months(page)).toBeVisible();
  await page.getByLabel('Month', { exact: true }).fill(month);
  await page.getByRole('button', { name: 'Prepare the month' }).click();
  await expect(months(page).getByRole('row', { name: new RegExp(SAID[month]!) })).toBeVisible();
}

test('P3: an Admin who approved a month of two is offered no Pay; the Owner, who did neither, is', async ({ page, baseURL }) => {
  await only(2);
  const id = await prepare(baseURL!, maker, MONTHS.other);
  await approve(baseURL!, second, id);
  await onPayroll(page, baseURL!, second, MONTHS.other);
  await expect(months(page).getByRole('row', { name: new RegExp(`${SAID[MONTHS.other]}.*Approved`) })).toBeVisible();
  await expect(payButton(page, MONTHS.other)).toHaveCount(0);
  // On Payroll payments the same Admin is refused in words that say who can.
  await page.goto('/hr/payroll-payments');
  const pay = payButton(page, MONTHS.other);
  await expect(months(page)).toBeVisible();
  say('P3 approver on Payroll payments, buttons', await pay.count());
  if (await pay.count() > 0) {
    await pay.click();
    await page.getByLabel('Pay from').selectOption({ label: 'Cash' });
    await page.getByRole('dialog').getByRole('button', { name: 'Pay what’s left' }).click();
    await expect(page.getByRole('dialog').getByRole('alert')).toContainText('You prepared or approved this month');
  }
  await onPayroll(page, baseURL!, owner, MONTHS.other);
  await expect(payButton(page, MONTHS.other)).toBeVisible();
});

test('P4: the Owner who prepared a month of two is not offered Pay', async ({ page, baseURL }) => {
  await only(2);
  const id = await prepare(baseURL!, owner, MONTHS.owners);
  await approve(baseURL!, second, id);
  await onPayroll(page, baseURL!, owner, MONTHS.owners);
  await expect(months(page).getByRole('row', { name: new RegExp(`${SAID[MONTHS.owners]}.*Approved`) })).toBeVisible();
  await expect(payButton(page, MONTHS.owners)).toHaveCount(0);
  const no = await call(baseURL!, owner, 'POST', `/payroll/months/${id}/owner-payment`, { id, accountId: await cash() });
  expect(no.body['code']).toBe('same_person');
});

test('P5: three payslips: no Pay for the Owner who approved them, and no way round', async ({ page, baseURL }) => {
  await only(3);
  const id = await prepare(baseURL!, maker, MONTHS.three);
  await approve(baseURL!, owner, id);
  await onPayroll(page, baseURL!, owner, MONTHS.three);
  await expect(months(page).getByRole('row', { name: new RegExp(`${SAID[MONTHS.three]}.*Approved`) })).toBeVisible();
  await expect(payButton(page, MONTHS.three)).toHaveCount(0);
  const no = await call(baseURL!, owner, 'POST', `/payroll/months/${id}/owner-payment`, { id, accountId: await cash() });
  expect(no.body['code']).toBe('owner_small_month');
});

test('P6: a month reopened behind the open dialog is refused in words, and nothing is paid', async ({ page, baseURL }) => {
  await only(1);
  const id = await prepare(baseURL!, maker, MONTHS.race);
  await approve(baseURL!, owner, id);
  await onPayroll(page, baseURL!, owner, MONTHS.race);
  await payButton(page, MONTHS.race).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Pay from').selectOption({ label: 'Cash' });
  const back = await call(baseURL!, second, 'POST', `/payroll/months/${id}/reopen`, { id, reason: 'A made-up check' });
  expect(back.status, JSON.stringify(back.body)).toBe(200);
  await dialog.getByRole('button', { name: 'Pay what’s left' }).click();
  await expect(dialog).toContainText('Only an approved month can be reopened or paid');
  expect((await row(baseURL!, owner, MONTHS.race)).status).toBe('open');
});

test('A1: attendance has no tick boxes, and a correction that changes nothing is not saved', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const boss = await seedPerson('stores', { name: `Boss ${R}` });
  const worker = await seedPerson('stores', { name: `Worker ${R}` });
  const id = await seedEmployee(worker, await seedEmployee(boss));
  const ist = new Date(Date.now() + 5.5 * 3_600_000);
  const today = ist.toISOString().slice(0, 10);
  const shown = today.split('-').reverse().join('-');
  await withDb(async (db) => { await db.query(`insert into radcore.attendance_days (employee_id, day, status, source) values ($1, $2, 'present', 'hr')`, [id, today]); });
  const trail = () => withDb(async (db) => (await db.query<{ status: string; source: string }>('select status, source from radcore.attendance_days where employee_id = $1', [id])).rows);
  await as(page, baseURL!, boss);
  await page.goto('/hr/attendance');
  await expect(page.getByRole('link', { name: new RegExp(`Worker ${R}`) })).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await page.getByRole('link', { name: new RegExp(`Worker ${R}`) }).click();
  await page.getByRole('button', { name: `Correct ${shown}` }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Status')).toHaveValue('present');
  await dialog.getByLabel('Reason').fill('Nothing really');
  await dialog.getByRole('button', { name: 'Save correction' }).click();
  await expect(dialog).toContainText('Nothing changes. Choose another status or late mark.');
  await expect(dialog.getByLabel('Reason')).toHaveValue('Nothing really');
  await noSideways(page);
  // The late mark alone is a change, and only it is in the history.
  await dialog.getByLabel('Marked late').check();
  await dialog.getByLabel('Reason').fill('Came at noon');
  await dialog.getByRole('button', { name: 'Save correction' }).click();
  await expect(page.getByText(/Came at noon/)).toBeVisible();
  await expect(page.getByText(/Nothing really/)).toHaveCount(0);
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  say('A1 rows', await trail());
  // A day with no row: what the page shows for it, saved again, leaves no row.
  const names = await page.getByRole('button', { name: /^Correct \d/ }).evaluateAll((b) => b.map((x) => x.getAttribute('aria-label') ?? ''));
  const empty = names.find((x) => x !== '' && x !== `Correct ${shown}`);
  say('A1 a day with no row', empty ?? 'none');
  if (empty !== undefined) {
    await page.getByRole('button', { name: empty }).click();
    await dialog.getByLabel('Reason').fill('Same again');
    await dialog.getByRole('button', { name: 'Save correction' }).click();
    await expect(dialog).toContainText('Nothing changes');
    expect(await trail()).toHaveLength(1);
  }
});

test('C1: every Confirm on the rates page has its own name and confirms its own row', async ({ page, baseURL }) => {
  await withDb(async (db) => { for (const x of ['pf_rates', 'esic_rates', 'pt_slabs', 'lwf_rates']) await db.query(`update radcore.${x} set confirmed = false`); });
  await as(page, baseURL!, maker);
  await page.goto('/hr/statutory');
  const buttons = page.getByRole('button', { name: /^Confirm / });
  await expect(buttons.first()).toBeVisible();
  const names = await buttons.evaluateAll((b) => b.map((x) => x.getAttribute('aria-label') ?? x.textContent ?? ''));
  say('C1 names', names);
  expect(names.length).toBeGreaterThan(5);
  expect(new Set(names).size).toBe(names.length);
  const last = names.at(-1)!;
  await page.getByRole('button', { name: last, exact: true }).click();
  await expect(page.getByRole('button', { name: last, exact: true })).toHaveCount(0);
  await expect(buttons).toHaveCount(names.length - 1);
  await seedStatutoryConfirmed();
});
