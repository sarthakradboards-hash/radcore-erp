// Test round only, never merged (radcore-erp#1130): a person's own weekly off and leave days a year (D-090). Made-up people and figures.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { formatDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { btn, call, enc, main, narrow, sql } from './o3.ts';
import { apiSignIn, builtInRoles, changePerson, lastMonth, seedBooksOpen, seedEmployee, seedLeaveBalance, seedPaidEmployee, seedPayrollReset, seedPerson, seedSetting, seedStatutoryConfirmed, type Person } from './people.ts';

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] }, expectedStatuses: [400, 403, 409, 422] });
test.describe.configure({ mode: 'serial', timeout: 300_000 });
const u = randomUUID().slice(0, 5).toUpperCase(), MONTH = lastMonth(), NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const say = (what: string, v: unknown) => console.log(`O1130 ${what} => ${JSON.stringify(v)}`);
const last = new Date(Date.UTC(+MONTH.slice(0, 4), +MONTH.slice(5), 0)).getUTCDate(), month = Array.from({ length: last }, (_, i) => `${MONTH}-${String(i + 1).padStart(2, '0')}`), on = (d: string) => NAMES[new Date(`${d}T00:00:00Z`).getUTCDay()]!, all = (w: string) => month.filter((d) => on(d) === w);
let hr: Person, boss: Person, w: Person, h: APIRequestContext, o: APIRequestContext, m: APIRequestContext, r: APIRequestContext, one = '', two = '', hrs = '';
async function ask(x: APIRequestContext, method: 'get' | 'post', path: string, data: object = {}): Promise<string> {
  const res = method === 'get' ? await x.get(`/api${path}?input=${enc(data)}`) : await x.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID() } }); if (res.status() === 200) return 'ok';
  const text = await res.text(); return /^\{"code":"([a-z_]+)"/.exec(text)?.[1] ?? `${res.status()} ${text.slice(0, 160)}`;
}
type Off = { company: string; offs: { fromDay: string; weekday: string | null }[]; leave: { typeId: string; name: string; daysAYear: number; own: number | null }[] };
const off = (x: APIRequestContext, id: string, fromDay: string, weekday: string | null) => ask(x, 'post', `/hr/employees/${id}/weekly-off`, { id, fromDay, weekday });
const timeOff = (x: APIRequestContext, id: string) => call<Off>(x, 'get', `/hr/employees/${id}/time-off?input=${enc({ id })}`);
const weekly = async (id: string) => (await call<{ days: { day: string; status: string }[] }>(h, 'get', `/hr/attendance/days?input=${enc({ employeeId: id, month: MONTH })}`)).days.filter((d) => d.status === 'weekly_off').map((d) => d.day);
const enter = async (page: Page, x: APIRequestContext) => changePerson(page, (await x.storageState()).cookies);
const unmark = (id: string, days: string[]) => sql('delete from radcore.attendance_days where employee_id = $1 and day = any($2::date[])', [id, days]);

test.beforeAll(async ({ baseURL }) => {
  await seedPayrollReset(MONTH); hr = await seedPerson('hr', { name: `Z hr ${u}` }); boss = await seedPerson('stores', { name: `Z boss ${u}` }); w = await seedPerson('stores', { name: `Z one ${u}` }); const own = await seedPerson('owner', { name: `Z owner ${u}` });
  h = await apiSignIn(baseURL!, hr.email); m = await apiSignIn(baseURL!, boss.email); o = await apiSignIn(baseURL!, own.email); r = await apiSignIn(baseURL!, w.email);
  hrs = await seedEmployee(hr); const bossId = await seedEmployee(boss); one = await seedPaidEmployee(w, '31000.00', MONTH); two = await seedPaidEmployee(await seedPerson('stores', { name: `Z two ${u}` }), '31000.00', MONTH);
  await sql('update radcore.employees set manager_id = $2 where id = $1', [one, bossId]); await seedLeaveBalance(one, 30); await seedSetting('hr.weekly_off', 'sunday'); await seedSetting('hr.rules_confirmed', true); await seedStatutoryConfirmed(); await seedBooksOpen(MONTH);
});
test.afterAll(async () => { await seedPayrollReset(MONTH); for (const x of [h, m, o, r]) await x.dispose(); });

test('1130-1 HR sets a weekly off on the page; attendance and pay follow it from its date', async ({ page }) => {
  await enter(page, h); await page.goto(`/hr/employees/${one}`); const box = page.getByRole('region', { name: 'Time off' }), offs = page.getByRole('table', { name: 'Own weekly off' }), d = page.getByRole('dialog');
  await expect(box).toContainText('The company’s weekly off is Sunday.'); await expect(box).toContainText('Follows the company’s weekly off.'); await narrow(page);
  // Nothing chosen, then a date before 2020: told, nothing saved.
  await btn(page, 'Change weekly off').click(); await expect(d).toContainText(`Change Z one ${u}’s weekly off`); await narrow(page); await d.getByRole('button', { name: 'Save' }).click(); await expect(d).toContainText('Choose a day'); await d.getByLabel('From').fill('2019-12-31'); await d.getByLabel('Weekly off').selectOption('tuesday'); await d.getByRole('button', { name: 'Save' }).click(); await expect(d).toContainText('Choose a date from 2020 on'); expect((await timeOff(h, one)).offs).toEqual([]);
  await d.getByLabel('From').fill(month[0]!); await d.getByRole('button', { name: 'Save' }).click(); await expect(d).toHaveCount(0); await expect(offs.getByRole('row').filter({ hasText: formatDate(month[0]!) })).toContainText('Tuesday'); await narrow(page);
  // Attendance: unmarked Tuesdays are off for this person and absent for the other; Sundays the other way round.
  for (const id of [one, two]) await unmark(id, [...all('tuesday'), ...all('sunday')]); expect(await weekly(one)).toEqual(all('tuesday')); expect(await weekly(two)).toEqual(all('sunday'));
  await page.goto(`/hr/attendance/${one}?month=${MONTH}`); await expect(main(page).getByRole('row').filter({ hasText: formatDate(all('tuesday')[0]!) })).toContainText('Weekly off'); await expect(main(page).getByRole('row').filter({ hasText: formatDate(all('sunday')[0]!) })).toContainText('Absent');
  // None from the 11th, the company's again from the 21st; the same date again corrects it.
  expect([await off(h, one, month[10]!, 'friday'), await off(h, one, month[10]!, null), await off(h, one, month[20]!, 'company')]).toEqual(['ok', 'ok', 'ok']); expect(await weekly(one)).toEqual([...all('tuesday').filter((x) => x < month[10]!), ...all('sunday').filter((x) => x >= month[20]!)].toSorted());
  await page.goto(`/hr/employees/${one}`); await expect(offs.getByRole('row')).toHaveCount(4); const rows = (await offs.getByRole('row').allInnerTexts()).slice(1).map((x) => x.replace(/\s+/g, ' ').trim()); say('the list, newest first', rows); expect(rows).toEqual([`${formatDate(month[20]!)} Same as the company`, `${formatDate(month[10]!)} No weekly off`, `${formatDate(month[0]!)} Tuesday`]); await narrow(page);
  await seedSetting('hr.weekly_off', 'tuesday'); expect((await weekly(one)).filter((x) => x >= month[20]!)).toEqual(all('tuesday').filter((x) => x >= month[20]!)); await seedSetting('hr.weekly_off', 'sunday');
  // Pay: back to Tuesdays all month. Both are marked present on Sundays and unmarked on Tuesdays: only the other one loses those days.
  for (const x of [month[10]!, month[20]!]) expect(await off(h, one, x, 'tuesday')).toBe('ok'); for (const id of [one, two]) await sql(`insert into radcore.attendance_days (employee_id, day, status, source) select $1, unnest($2::date[]), 'present', 'hr'`, [id, all('sunday')]);
  const id = (await call<{ id: string }>(h, 'post', '/payroll/months', { month: MONTH, inputs: [] })).id, slips = (await call<{ payslips: Record<string, unknown>[] }>(h, 'get', `/payroll/months/${id}?input=${enc({ id })}`)).payslips, slip = (e: string) => slips.find((x) => x['employeeId'] === e)!;
  say('this person’s payslip', slip(one)); say('the other’s', slip(two)); const net = (e: string) => Number(slip(e)['net']); expect(net(one), 'Tuesday 1 December has no attendance in the six days before it, so it is not paid').toBe(28200); expect(net(two)).toBeLessThan(net(one) - 3000);
});

test('1130-2 a closed month, oneself and everyone who may not are refused', async ({ page, baseURL }) => {
  await sql(`insert into radcore.month_locks (month, closed) values ($1, true) on conflict (month) where employee_id is null do update set closed = true`, [MONTH]);
  const before = await timeOff(h, one), next = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10), back = new Date(Date.parse(`${month[0]!}T00:00:00Z`) - 20 * 86_400_000).toISOString().slice(0, 10);
  await enter(page, h); await page.goto(`/hr/employees/${one}`); await btn(page, 'Change weekly off').click(); const d = page.getByRole('dialog'); await d.getByLabel('From').fill(month[4]!); await d.getByLabel('Weekly off').selectOption('none'); await d.getByRole('button', { name: 'Save' }).click(); await expect(d.getByRole('alert')).toBeVisible(); say('a closed month, on the page', await d.getByRole('alert').allInnerTexts()); await expect(d.getByLabel('From')).toHaveValue(month[4]!); await narrow(page);
  expect([await off(h, one, month[4]!, null), await off(h, one, back, null), await off(h, one, next, 'friday')]).toEqual(['month_closed', 'month_closed', 'ok']); expect((await timeOff(h, one)).offs).toEqual([{ fromDay: next, weekday: 'friday' }, ...before.offs]);
  const type = before.leave.find((x) => x.name === 'Earned')!.typeId, days = (x: APIRequestContext, id: string, n: number | null) => ask(x, 'post', `/hr/employees/${id}/leave-days`, { id, typeId: type, days: n });
  // Oneself: HR has the key, and is still told no, on the page too.
  expect([await off(h, hrs, next, 'friday'), await days(h, hrs, 99)]).toEqual(['own_time_off', 'own_time_off']); page.on('dialog', (x) => { void x.accept(); }); await page.goto(`/hr/employees/${hrs}`); await btn(page, 'Change weekly off').click(); await d.getByLabel('From').fill(next); await d.getByLabel('Weekly off').selectOption('friday'); await d.getByRole('button', { name: 'Save' }).click(); await expect(d).toContainText('You can’t change your own weekly off or leave days. Someone else must.'); const mine = await timeOff(h, hrs); expect(mine.offs).toEqual([]); expect(mine.leave.every((x) => x.own === null)).toBe(true);
  // The owner reads it and has nothing to press; every other role, and the person's own manager, changes nothing.
  await enter(page, o); await page.goto(`/hr/employees/${one}`); await expect(page.getByRole('table', { name: 'Own weekly off' })).toContainText('Friday'); await expect(btn(page, 'Change weekly off')).toHaveCount(0); await expect(page.getByRole('button', { name: /^Change .* days$/ })).toHaveCount(0);
  const told: Record<string, string[]> = { manager: [await off(m, one, next, null), await days(m, one, 99), await ask(m, 'get', `/hr/employees/${one}/time-off`, { id: one })] };
  for (const k of (await builtInRoles()).map((x) => x.key).filter((x) => !['admin', 'hr'].includes(x))) { const x = await apiSignIn(baseURL!, (await seedPerson(k, { name: `Z try ${k.replaceAll('_', '-')} ${u}` })).email); told[k] = [await off(x, one, next, null), await days(x, one, 99), await ask(x, 'get', `/hr/employees/${one}/time-off`, { id: one })]; await x.dispose(); }
  say('change the off, change the days, read', told); for (const [k, v] of Object.entries(told)) expect(v.slice(0, 2), k).toEqual(['forbidden', 'forbidden']); expect((await timeOff(h, one)).offs[0]).toEqual({ fromDay: next, weekday: 'friday' });
  await seedPayrollReset(MONTH); await sql(`update radcore.month_locks set closed = false where month = $1`, [MONTH]);
});

test('1130-3 leave days a year: own, none, and back to the company’s; leave counts the person’s own weekly off', async ({ page }) => {
  await enter(page, h); await page.goto(`/hr/employees/${one}`); const table = page.getByRole('table', { name: 'Leave days a year' }), row = table.getByRole('row').filter({ hasText: 'Earned' }), d = page.getByRole('dialog'), balance = () => call<{ onHand: unknown }>(r, 'get', `/me/leave?input=${enc({})}`).then((x) => x.onHand), had = await balance(); page.on('dialog', (x) => { void x.accept(); });
  const put = async (v: string) => { await btn(page, 'Change Earned days').click(); await d.getByLabel('Days a year').fill(v); await d.getByRole('button', { name: 'Save' }).click(); };
  await expect(row).toContainText('15 (company)'); for (const bad of ['1.5', '-1', '367', 'ten']) { await put(bad); await expect(d.getByLabel('Days a year')).toHaveAttribute('aria-invalid', 'true'); say(`"${bad}"`, (await d.innerText()).replace(/\s+/g, ' ').slice(-120)); await d.getByRole('button', { name: 'Cancel' }).click(); await expect(d).toHaveCount(0); }
  await put('24'); await expect(d).toHaveCount(0); await expect(row.getByRole('cell', { name: '24', exact: true })).toBeVisible(); await btn(page, 'Change Earned days').click(); await expect(d.getByLabel('Days a year')).toHaveValue('24'); await narrow(page); await d.getByRole('button', { name: 'Cancel' }).click(); await put('0'); await expect(row.getByRole('cell', { name: '0', exact: true })).toBeVisible(); await put(''); await expect(row).toContainText('15 (company)'); await put('20'); await expect(row.getByRole('cell', { name: '20', exact: true })).toBeVisible();
  expect(await balance(), 'leave already given stays').toEqual(had); expect((await timeOff(h, two)).leave.every((x) => x.own === null), 'nobody else’s moved').toBe(true);
  // Leave over a weekend in March 2027, Saturday 6 to Tuesday 9: Friday off counts all four; then Sunday off, counted again on approval: three.
  const type = (await timeOff(h, one)).leave.find((x) => x.name === 'Earned')!.typeId, leave = async (fromDay: string, toDay: string) => (await call<{ id: string }>(r, 'post', '/me/leave', { typeId: type, fromDay, toDay, half: false })).id, mine = async (id: string) => (await call<{ requests: { id: string; halves: number; status: string }[] }>(r, 'get', `/me/leave?input=${enc({})}`)).requests.find((x) => x.id === id)!;
  expect(await off(h, one, '2027-03-01', 'friday')).toBe('ok'); const four = await leave('2027-03-06', '2027-03-09'), alone = await leave('2027-03-15', '2027-03-15'); expect((await mine(four)).halves).toBe(8); expect(await ask(r, 'post', '/me/leave', { typeId: type, fromDay: '2027-03-12', toDay: '2027-03-12', half: false })).toBe('no_working_days');
  expect(await off(h, one, '2027-03-01', 'sunday')).toBe('ok'); await enter(page, m); await page.goto('/hr/leave'); say('the manager reads', (await main(page).innerText()).replace(/\s+/g, ' ').slice(0, 500)); expect(await ask(m, 'post', `/hr/leave/${four}/decision`, { id: four, decision: 'approve' })).toBe('ok'); expect(await mine(four)).toMatchObject({ halves: 6, status: 'approved' });
  // The one day asked for has become the weekly off: the approver is told, and can still reject it.
  expect(await off(h, one, '2027-03-10', 'monday')).toBe('ok'); await page.reload(); await page.getByRole('button', { name: `Approve Z one ${u}’s leave` }).click(); await expect(main(page)).toContainText(/weekly off|holiday|working day/i); say('the approver is told', await page.getByRole('alert').allInnerTexts()); await narrow(page); expect((await mine(alone)).status).toBe('pending'); expect(await ask(m, 'post', `/hr/leave/${alone}/decision`, { id: alone, decision: 'reject', reason: 'E2E: a day off' })).toBe('ok');
  say('balance before and after', [had, await balance()]);
});
