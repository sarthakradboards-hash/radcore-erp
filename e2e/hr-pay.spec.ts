// RAD-213 (ADR-014 §3, D-20): a salary change from a date leaves the earlier salary as it was; a bank change waits for
// a second person (admin proposes, owner approves in Pay approvals); HR sees pay and proposes but never
// approves (D-109); and someone without pay:read sees the figures masked.
import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSession, changePerson, seedPerson, seedRole, type Person } from './people.ts';

test.describe.configure({ mode: 'serial' });

const R = randomBytes(3).toString('hex').toUpperCase();
let admin: Person;
let owner: Person;
let hr: Person;
let viewer: Person;
let profile = '';

async function signedIn(page: Page, baseURL: string, who: Person): Promise<void> {
  const a = await apiSession(baseURL, who.email);
  await changePerson(page, (await a.storageState()).cookies);
  await a.dispose();
}
// Nothing scrolls the page sideways: a wide table scrolls in its own box (auditor-3 on #695).
const noSideways = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
const post = async (api: APIRequestContext, url: string, data: unknown) => {
  const res = await api.post(url, { headers: { 'idempotency-key': randomUUID() }, data });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as Record<string, unknown>;
};

test.beforeAll(async ({ baseURL }) => {
  admin = await seedPerson('admin', { name: `E2E Pay Admin ${R}` });
  owner = await seedPerson('owner', { name: `E2E Pay Owner ${R}` });
  hr = await seedPerson('hr', { name: `E2E Pay HR ${R}` });
  // No built-in role reads employees without pay (D-109), so a role of this test's own.
  await seedRole('hr_no_pay', 'E2E employees without pay', ['session:read', 'employees:read']);
  viewer = await seedPerson('hr_no_pay', { name: `E2E Pay Viewer ${R}` });
  // An employee whose April salary is already approved: the admin proposes it, the owner approves it.
  const maker = await apiSession(baseURL!, admin.email);
  const employeeId = (await post(maker, '/api/hr/employees', { code: `PAY-${R}`, name: `Asha ${R}` }))['id'] as string;
  const april = (await post(maker, '/api/payroll/salaries', { employeeId, fromDate: '2026-04-01', basic: '20000.00', hra: '8000.00',
    otherAllowances: '2000.00', pfOnFullBasic: false }))['id'] as string;
  await maker.dispose();
  const checker = await apiSession(baseURL!, owner.email);
  const pending = (await (await checker.get(`/api/approvals/salary-change?input=${encodeURIComponent(JSON.stringify({ filter: {}, limit: 200 }))}`)).json()) as { items: { id: string; recordId: string }[] };
  const id = pending.items.find((p) => p.recordId === april)?.id ?? '';
  const shown = (await (await checker.get(`/api/approvals/salary-change/${id}?input=${encodeURIComponent(JSON.stringify({ id }))}`)).json()) as { versionHash: string };
  await post(checker, `/api/approvals/salary-change/${id}/decision`, { id, decision: 'approve', versionHash: shown.versionHash });
  await checker.dispose();
  profile = `/hr/employees/${employeeId}`;
});

test('a salary from October leaves April as it was, and a bank change waits for the owner', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, admin);
  await page.goto(profile);
  const salaries = page.getByRole('table', { name: 'Salary' });
  await expect(salaries.getByRole('row').filter({ hasText: '20,000.00' })).toContainText('Approved');
  await page.getByRole('button', { name: 'Change salary' }).click();
  let dialog = page.getByRole('dialog', { name: `Change Asha ${R}’s salary` });
  await dialog.getByLabel('From').fill('2026-10-01');
  await dialog.getByLabel('Basic', { exact: true }).fill('25000');
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  await expect(salaries.getByRole('row').filter({ hasText: '25,000.00' })).toContainText('Waiting for approval');
  await page.getByRole('button', { name: 'Change bank account' }).click();
  dialog = page.getByRole('dialog', { name: `Change Asha ${R}’s bank account` });
  await dialog.getByLabel('From').fill('2026-10-01');
  await dialog.getByLabel('Account number').fill('123456789012');
  await dialog.getByLabel('IFSC').fill('SBIN0001234');
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  const banks = page.getByRole('table', { name: 'Bank account' });
  await expect(banks.getByRole('row').filter({ hasText: 'Ends 9012' })).toContainText('Waiting for approval');
  await expectAccessible(page);

  // The owner approves both in Pay approvals, exactly as shown, at a phone's width.
  await signedIn(page, baseURL!, owner);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/hr/pay-approvals');
  for (const [n, [caption, figure]] of ([['Salary changes waiting', '₹25,000.00'], ['Bank changes waiting', 'Ends 9012']] as const).entries()) {
    await page.getByRole('table', { name: caption }).getByRole('button', { name: new RegExp(`^Review change [0-9]+, by E2E Pay Admin ${R}`) }).click();
    await expect(page.locator('dl[aria-label="The change"]').filter({ hasText: figure })).toBeVisible();
    await noSideways(page);
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await page.getByRole('dialog', { name: 'Approve this change?' }).getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByText('Approved.', { exact: true })).toHaveCount(n + 1);
  }
  await page.goto(profile);
  await expect(salaries.getByRole('row').filter({ hasText: '25,000.00' })).toContainText('Approved');
  await expect(salaries.getByRole('row').filter({ hasText: '20,000.00' })).toContainText('8,000.00');
  await expect(banks.getByRole('row').filter({ hasText: 'Ends 9012' })).toContainText('Approved');
  await noSideways(page);
  await banks.getByRole('button', { name: 'Show the account ending 9012' }).click();
  await expect(banks).toContainText('123456789012');
  await banks.getByRole('button', { name: 'Hide the account ending 9012' }).click();
  await expect(banks).not.toContainText('123456789012');
});

test('HR sees the figures and can propose a change, but has nothing to approve', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, hr);
  await page.goto(profile);
  await expect(page.getByRole('table', { name: 'Salary' })).toContainText('25,000.00');
  await expect(page.getByRole('button', { name: 'Change salary' })).toBeVisible();
  await page.goto('/hr/pay-approvals');
  await expect(page.getByText('You can’t approve pay changes.')).toBeVisible();
});

test('without pay:read every figure and account is masked, and can\'t be changed', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, viewer);
  await page.goto(profile);
  const salaries = page.getByRole('table', { name: 'Salary' });
  await expect(salaries.getByRole('row')).toHaveCount(3);
  await expect(salaries).toContainText('Hidden');
  await expect(salaries).not.toContainText('25,000');
  await expect(page.getByRole('table', { name: 'Bank account' })).not.toContainText('9012');
  await expect(page.getByRole('button', { name: 'Change salary' })).toHaveCount(0);
  await expectAccessible(page);
});
