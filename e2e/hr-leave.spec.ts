// RAD-215 (ADR-014 §5): an employee asks for leave from My work, their manager approves it on Leave to decide, and the
// balance drops; nobody approves their own (the API refuses it). Dates are fixed and past, so the journey doesn't depend
// on the day it runs. The employee's pages run at 320 px.
import { randomBytes, randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { apiSignIn, seedEmployee, seedLeaveBalance, seedPerson, type Person } from './people.ts';

test.describe.configure({ mode: 'serial' });

const R = randomBytes(3).toString('hex').toUpperCase();
let hr: Person;
let boss: Person;
let worker: Person;
let hrEmployee = '';

async function signedIn(page: Page, baseURL: string, who: Person): Promise<void> {
  await page.context().clearCookies();
  const a = await apiSignIn(baseURL, who.email);
  await page.context().addCookies((await a.storageState()).cookies);
  await a.dispose();
}
const noSideways = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

test.beforeAll(async () => {
  hr = await seedPerson('hr', { name: `E2E Leave HR ${R}` });
  boss = await seedPerson('stores', { name: `E2E Leave Boss ${R}` });
  worker = await seedPerson('stores', { name: `E2E Leave Worker ${R}` });
  hrEmployee = await seedEmployee(hr);
  const workerEmployee = await seedEmployee(worker, await seedEmployee(boss, hrEmployee));
  await seedLeaveBalance(workerEmployee, 30);
});

test('an ask is approved by the manager and the balance drops', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await signedIn(page, baseURL!, worker);
  await page.goto('/tasks/my-work');
  await expect(page.getByRole('row', { name: /Earned.*15 days/ })).toBeVisible();
  await page.getByRole('button', { name: 'Ask for leave' }).click();
  await page.getByLabel('Type').selectOption({ label: 'Earned' });
  await page.getByLabel('First day').fill('2026-03-02');
  await page.getByLabel('Last day').fill('2026-03-03');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('row', { name: /Earned.*Waiting/ })).toBeVisible();
  await noSideways(page);

  await signedIn(page, baseURL!, boss);
  await page.goto('/hr/leave');
  await page.getByRole('button', { name: `Approve E2E Leave Worker ${R}’s leave` }).click();
  await expect(page.getByText('Nothing is waiting.')).toBeVisible();
  await noSideways(page);

  await signedIn(page, baseURL!, worker);
  await page.goto('/tasks/my-work');
  await expect(page.getByRole('row', { name: /Earned.*13 days/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /Earned.*Approved/ })).toBeVisible();
  await noSideways(page);
});

test('nobody decides their own leave, even with leave approval', async ({ baseURL }) => {
  await seedLeaveBalance(hrEmployee, 30);
  const api = await apiSignIn(baseURL!, hr.email);
  const types = (await (await api.get(`/api/hr/leave-types?input=${encodeURIComponent('{}')}`)).json()) as { items: { id: string; name: string }[] };
  const typeId = types.items.find((t) => t.name === 'Earned')?.id ?? '';
  const send = (path: string, data: unknown) => api.post(path, { headers: { 'idempotency-key': randomUUID() }, data });
  const asked = await send('/api/me/leave', { typeId, fromDay: '2026-03-09', toDay: '2026-03-09', half: false });
  expect(asked.status(), await asked.text()).toBe(200);
  const id = ((await asked.json()) as { id: string }).id;
  const own = await send(`/api/hr/leave/${id}/decision`, { id, decision: 'approve' });
  expect(own.status()).toBe(422);
  expect(((await own.json()) as { code: string }).code).toBe('own_request');
  await api.dispose();
});

test('leave over the balance is refused under the default setting', async ({ baseURL }) => {
  const api = await apiSignIn(baseURL!, worker.email);
  const types = (await (await api.get(`/api/hr/leave-types?input=${encodeURIComponent('{}')}`)).json()) as { items: { id: string; name: string }[] };
  const typeId = types.items.find((t) => t.name === 'Earned')?.id ?? '';
  // 13 days are left; a month of working days is more.
  const over = await api.post('/api/me/leave', { headers: { 'idempotency-key': randomUUID() }, data: { typeId, fromDay: '2026-06-01', toDay: '2026-06-30', half: false } });
  expect(over.status()).toBe(422);
  expect(((await over.json()) as { code: string }).code).toBe('leave_short');
  await api.dispose();
});

test('a rejection needs a reason, and the employee sees it', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, worker);
  const api = await apiSignIn(baseURL!, worker.email);
  const types = (await (await api.get(`/api/hr/leave-types?input=${encodeURIComponent('{}')}`)).json()) as { items: { id: string; name: string }[] };
  const typeId = types.items.find((t) => t.name === 'Earned')?.id ?? '';
  const asked = await api.post('/api/me/leave', { headers: { 'idempotency-key': randomUUID() }, data: { typeId, fromDay: '2026-03-16', toDay: '2026-03-16', half: false } });
  expect(asked.status(), await asked.text()).toBe(200);
  await api.dispose();

  await signedIn(page, baseURL!, boss);
  await page.goto('/hr/leave');
  await page.getByRole('button', { name: `Reject E2E Leave Worker ${R}’s leave` }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Reject' }).click();
  await expect(dialog.getByText('Say why')).toBeVisible();
  await dialog.getByLabel('Reason').fill('Month-end rush');
  await dialog.getByRole('button', { name: 'Reject' }).click();
  await expect(page.getByText('Nothing is waiting.')).toBeVisible();

  await signedIn(page, baseURL!, worker);
  await page.goto('/tasks/my-work');
  await expect(page.getByRole('row', { name: /Rejected: Month-end rush/ })).toBeVisible();
});

test('Leave types fit a phone and show the defaults', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await signedIn(page, baseURL!, await seedPerson('admin', { name: `E2E Leave Admin ${R}` }));
  await page.goto('/hr/leave-types');
  await expect(page.getByRole('row', { name: /Earned/ })).toBeVisible();
  await noSideways(page);
});
