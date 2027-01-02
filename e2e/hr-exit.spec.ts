// RAD-219 (ADR-014 §10, D-12): HR records an exit whose last day has passed, and the sign-in is switched off with its sessions;
// the final settlement is prepared by one person and needs another to approve it; and the leaver's history stays readable.
// The last day is the end of last month (never today's), so the month's salary is exact whatever its length. The pages run at 320 px.
import { randomBytes, randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { apiSession, apiSignIn, changePerson, lastMonth, seedBooksOpen, seedEmployee, seedFinalReset, seedOffPayroll, seedPaidEmployee, seedPerson, seedSetting, seedStatutoryConfirmed, type Person } from './people.ts';
import { monthText } from '../apps/web/lib/month.ts';

test.describe.configure({ mode: 'serial', timeout: 90_000 });

const MONTH = lastMonth();
const SAID = monthText(MONTH); // as the screens say it
const LAST_DAY = new Date(Date.UTC(Number(MONTH.slice(0, 4)), Number(MONTH.slice(5, 7)), 0)).toISOString().slice(0, 10);
const R = randomBytes(3).toString('hex').toUpperCase();
let maker: Person;
let owner: Person;
let leaver: Person;
let leaverId = '';
let stayerId = '';

async function signedIn(page: Page, baseURL: string, who: Person): Promise<void> {
  const a = await apiSession(baseURL, who.email);
  await changePerson(page, (await a.storageState()).cookies);
  await a.dispose();
}
const noSideways = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

test.beforeAll(async () => {
  maker = await seedPerson('admin', { name: `E2E Exit Maker ${R}` });
  owner = await seedPerson('owner', { name: `E2E Exit Owner ${R}` });
  leaver = await seedPerson('stores', { name: `E2E Exit Leaver ${R}` });
  leaverId = await seedPaidEmployee(leaver, '30000.00', MONTH);
  // Off the regular runs from the start: hr-payroll prepares last month too, and a person who left after that would make its month stale.
  await seedOffPayroll(leaverId);
  // No salary, so the payroll runs of other specs leave them out however this goes.
  stayerId = await seedEmployee(await seedPerson('stores', { name: `E2E Exit Stayer ${R}` }));
  await seedSetting('hr.rules_confirmed', true);
  await seedStatutoryConfirmed();
  await seedBooksOpen(MONTH);
});
test.afterAll(() => seedFinalReset(leaverId, MONTH));

async function openExit(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Record exit' }).click();
}

test('an exit whose last day has passed switches the sign-in off and ends the sessions', async ({ page, baseURL }) => {
  const before = await apiSignIn(baseURL!, leaver.email);
  expect((await before.get('/api/me/payslips')).status()).toBe(200);
  await page.setViewportSize({ width: 320, height: 800 });
  await signedIn(page, baseURL!, maker);
  // A last day still to come can be recorded and taken back.
  await page.goto(`/hr/employees/${stayerId}`);
  await openExit(page);
  await page.getByLabel('Kind').selectOption({ label: 'Termination' });
  await page.getByLabel('Last working day').fill('2099-01-01');
  await page.getByRole('dialog').getByRole('button', { name: 'Record exit' }).click();
  const far = page.getByRole('dialog', { name: `Record E2E Exit Stayer ${R}’s exit?` });
  await expect(far).toContainText('You can take it back until then');
  await far.getByRole('button', { name: 'Record exit' }).click();
  await expect(far).toBeHidden();
  await page.getByRole('button', { name: 'Take the exit back' }).click();
  const sure = page.getByRole('dialog', { name: `Take back E2E Exit Stayer ${R}’s exit?` });
  await noSideways(page);
  await sure.getByRole('button', { name: 'Take the exit back' }).click();
  await expect(sure).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Leaving the company' })).toHaveCount(0);

  await page.goto(`/hr/employees/${leaverId}`);
  await openExit(page);
  await page.getByLabel('Kind').selectOption({ label: 'Resignation' });
  await page.getByLabel('Last working day').fill(LAST_DAY);
  await page.getByLabel('Reason (optional)').fill('Moving away');
  await noSideways(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Record exit' }).click();
  // Nothing happens until it is confirmed, with the person, the kind, the last day and what follows.
  const ask = page.getByRole('dialog', { name: `Record E2E Exit Leaver ${R}’s exit?` });
  await expect(ask).toContainText('Resignation, last working day');
  await expect(ask).toContainText('takes effect now and can’t be taken back: their sign-in switches off, their sessions end, and they leave payroll');
  expect((await before.get('/api/me/payslips')).status()).toBe(200);
  await noSideways(page);
  await ask.getByRole('button', { name: 'Record exit' }).click();
  await expect(ask).toBeHidden(); // the dialog shuts once the save answers (its own text also reads "Resignation, last working day")
  await expect(page.getByText('Resignation, last working day', { exact: false }).first()).toBeVisible();
  // Their open session is gone, and they can't sign in again.
  expect((await before.get('/api/me/payslips')).status()).toBe(401);
  await before.dispose();
  await expect(apiSignIn(baseURL!, leaver.email)).rejects.toThrow();
});

test('the final settlement is prepared by one person and approved by another', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await signedIn(page, baseURL!, maker);
  await page.goto(`/hr/employees/${leaverId}`);
  await expect(page.getByText('Gratuity and notice recovery aren’t worked out here.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Prepare final settlement' }).click();
  const see = page.getByRole('link', { name: 'Prepared: see Payroll' });
  await expect(see).toBeVisible();
  expect((await see.boundingBox())!.height).toBeGreaterThanOrEqual(24);
  await see.click();
  const mine = page.getByRole('table', { name: 'Payroll months' }).getByRole('row', { name: new RegExp(`${SAID}: Final settlement: E2E Exit Leaver ${R}.*Waiting for someone else to approve it`) });
  await expect(mine).toBeVisible();
  await mine.getByRole('button', { name: new RegExp(`Open .*${SAID}`) }).click();
  // 30,000 for the whole month less PF 1,800 (the leaver is over ESIC's limit): 28,200.
  await expect(page.getByRole('row', { name: new RegExp(`E2E Exit Leaver ${R}.*30,000\\.00.*28,200\\.00`) })).toBeVisible();
  await noSideways(page);

  const api = await apiSession(baseURL!, maker.email);
  const months = (await (await api.get(`/api/payroll/months?input=${encodeURIComponent('{}')}`)).json()) as { items: { id: string; who: string | null }[] };
  const month = months.items.find((m) => m.who === `E2E Exit Leaver ${R}`)?.id ?? '';
  const pending = (await (await api.get(`/api/approvals/payroll-month?input=${encodeURIComponent('{"filter":{},"limit":200}')}`)).json()) as { items: { id: string; recordId: string }[] };
  const id = pending.items.find((p) => p.recordId === month)?.id ?? '';
  expect(id).not.toBe('');
  const shown = (await (await api.get(`/api/approvals/payroll-month/${id}?input=${encodeURIComponent(JSON.stringify({ id }))}`)).json()) as { versionHash: string };
  const decide = { 'idempotency-key': randomUUID() };
  const own = await api.post(`/api/approvals/payroll-month/${id}/decision`, { headers: decide, data: { id, decision: 'approve', versionHash: shown.versionHash } });
  expect([own.status(), ((await own.json()) as { code: string }).code]).toEqual([422, 'own_request']);
  await api.dispose();

  const second = await apiSession(baseURL!, owner.email);
  const ok = await second.post(`/api/approvals/payroll-month/${id}/decision`, { headers: { 'idempotency-key': randomUUID() }, data: { id, decision: 'approve', versionHash: shown.versionHash } });
  expect(ok.status(), await ok.text()).toBe(200);
  await second.dispose();
  await page.reload();
  await expect(page.getByRole('row', { name: new RegExp(`${SAID}: Final settlement: E2E Exit Leaver ${R}.*Approved`) })).toBeVisible();
});

test('the leaver’s history stays readable', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await signedIn(page, baseURL!, maker); // not the owner: a second owner sign-in waits out the authenticator's 30 s window
  await page.goto(`/hr/employees/${leaverId}`);
  await expect(page.getByRole('heading', { name: new RegExp(`E2E Exit Leaver ${R}`) })).toBeVisible();
  await expect(page.getByText('Resignation, last working day', { exact: false }).first()).toBeVisible();
  await noSideways(page);
  const days = (await (await page.request.get(`/api/hr/attendance/days?input=${encodeURIComponent(JSON.stringify({ employeeId: leaverId, month: MONTH }))}`)).json()) as { days: unknown[] };
  expect(days.days.length).toBe(Number(LAST_DAY.slice(8)));
});
