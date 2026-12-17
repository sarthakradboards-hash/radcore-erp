// RAD-212 (ADR-014 §2): an applicant moved to offer and hired at /hr/hiring becomes an employee, whose profile opens; an admin
// gives them a sign-in through the user invite. A role holding employees:read without pii:read sees the phone and email masked.
import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole, type Person } from './people.ts';

test.describe.configure({ mode: 'serial' });

const R = randomUUID().slice(0, 6).toUpperCase();
const ROLE = 'hr_no_pii';
let admin: Person;
let viewer: Person;
let api: APIRequestContext;
let profile = '';

// `from`: a sign-in already made for this person. A second one within the authenticator's 30 s window waits out the rest of it,
// which is most of the test's 30 s whenever the spec before ends on a window's edge (hr-exit did).
async function signedIn(page: Page, baseURL: string, who: Person, from?: APIRequestContext): Promise<void> {
  await page.context().clearCookies();
  const a = from ?? await apiSignIn(baseURL, who.email);
  await page.context().addCookies((await a.storageState()).cookies);
  if (from === undefined) await a.dispose();
}

test.beforeAll(async ({ baseURL }) => {
  await seedRole(ROLE, 'E2E employees, no personal data', ['session:read', 'employees:read']);
  admin = await seedPerson('admin', { name: `E2E HR Admin ${R}` });
  viewer = await seedPerson(ROLE, { name: `E2E HR Viewer ${R}` });
  api = await apiSignIn(baseURL!, admin.email);
  const opening = await api.post('/api/hr/openings', { headers: { 'idempotency-key': randomUUID() }, data: { title: `Mechanic ${R}` } });
  expect(opening.status(), await opening.text()).toBe(200);
  const openingId = ((await opening.json()) as { id: string }).id;
  for (const data of [{ openingId, name: `Kiran ${R}`, phone: '9876512345', email: `kiran.${R.toLowerCase()}@e2e.test` }, { openingId, name: `Ravi ${R}` }]) {
    const applicant = await api.post('/api/hr/applicants', { headers: { 'idempotency-key': randomUUID() }, data });
    expect(applicant.status(), await applicant.text()).toBe(200);
  }
});
test.afterAll(async () => { await api?.dispose(); });

test('a hired applicant becomes an employee, and is given a sign-in', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, admin, api);
  await page.goto('/hr/hiring');
  await page.getByLabel('Opening').selectOption({ label: `Mechanic ${R}` });
  const row = page.getByRole('row').filter({ hasText: `Kiran ${R}` });
  await expect(row).toContainText('Applied');
  await expectAccessible(page);
  await row.getByRole('button', { name: `Actions for Kiran ${R}` }).click();
  await page.getByRole('menuitem', { name: 'Move to Offer' }).click();
  await expect(row).toContainText('Offer');
  // Rejecting asks first.
  const ravi = page.getByRole('row').filter({ hasText: `Ravi ${R}` });
  await ravi.getByRole('button', { name: `Actions for Ravi ${R}` }).click();
  await page.getByRole('menuitem', { name: 'Move to Rejected' }).click();
  await page.getByRole('dialog', { name: `Reject Ravi ${R}?` }).getByRole('button', { name: 'Reject' }).click();
  await expect(ravi).toContainText('Rejected');
  await row.getByRole('button', { name: `Actions for Kiran ${R}` }).click();
  await page.getByRole('menuitem', { name: 'Hire' }).click();
  const dialog = page.getByRole('dialog', { name: `Hire Kiran ${R}` });
  await dialog.getByLabel('Employee code').fill(`E2E-${randomBytes(3).toString('hex').toUpperCase()}`);
  await dialog.getByLabel('Joining date').fill('2026-12-01');
  await dialog.getByLabel('Department').fill('Workshop');
  await dialog.getByLabel('Works in').selectOption({ label: 'Maharashtra' });
  await dialog.getByRole('button', { name: 'Hire' }).click();
  await expect(page.getByRole('heading', { level: 1, name: new RegExp(`Kiran ${R}`) })).toBeVisible();
  profile = page.url();
  const facts = page.getByRole('definition');
  await expect(facts.filter({ hasText: '+919876512345' })).toBeVisible();
  await expect(facts.filter({ hasText: 'Maharashtra' })).toBeVisible();
  await expect(facts.filter({ hasText: 'No sign-in' })).toBeVisible();
  await page.getByLabel('Email for signing in').fill(`kiran.${R.toLowerCase()}.signin@e2e.test`);
  await page.getByLabel('Role').selectOption({ label: 'Technician' });
  await page.getByRole('button', { name: 'Send the invite' }).click();
  await expect(facts.filter({ hasText: 'Has a sign-in' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send the invite' })).toHaveCount(0);
  await expectAccessible(page);
});

test('without pii:read the profile and the list show the phone and email masked', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, viewer);
  await page.goto(profile);
  const facts = page.getByRole('definition');
  await expect(facts.filter({ hasText: 'Hidden, ends 2345' })).toBeVisible();
  await expect(page.getByText('+919876512345')).toHaveCount(0);
  await expect(page.getByText(`kiran.${R.toLowerCase()}@e2e.test`)).toHaveCount(0);
  await expectAccessible(page);
  // At a phone's width the facts keep admin.css's grid (auditor-3: the HR layout imports it) and nothing scrolls sideways.
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.getByRole('definition').first().evaluate((d) => getComputedStyle(d.parentElement!).display)).toBe('grid');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.goto('/hr/employees');
  await expect(page.getByRole('row').filter({ hasText: `Kiran ${R}` })).toContainText('Hidden, ends 2345');
});
