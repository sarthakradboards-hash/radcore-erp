// RAD-218 (ADR-014 §9): an employee finds their own payslip in My work, shares it as a link that anyone can open and prints it;
// another employee can't touch it; and accounts' bank list totals the net pay, leaving out nil pay and naming a person with no
// account. The month is a fixed past one, made in the database (hr-payroll runs the engine). The employee's pages run at 320 px.
import { randomBytes, randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { apiSignIn, seedEmployee, seedPaidMonth, seedPayrollReset, seedPerson, type Person } from './people.ts';

test.describe.configure({ mode: 'serial' });

const R = randomBytes(3).toString('hex').toUpperCase();
const MONTH = '2031-03';
let admin: Person;
let alice: Person;
let bob: Person;
let aliceSlip = '';

async function signedIn(page: Page, baseURL: string, who: Person): Promise<void> {
  await page.context().clearCookies();
  const a = await apiSignIn(baseURL, who.email);
  await page.context().addCookies((await a.storageState()).cookies);
  await a.dispose();
}
const noSideways = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

test.beforeAll(async () => {
  admin = await seedPerson('admin', { name: `E2E Slip Admin ${R}` });
  alice = await seedPerson('stores', { name: `E2E Slip Alice ${R}` });
  bob = await seedPerson('stores', { name: `E2E Slip Bob ${R}` });
  const carol = await seedPerson('stores', { name: `E2E Slip Carol ${R}` });
  const dave = await seedPerson('stores', { name: `E2E Slip Dave ${R}` });
  const slips = await seedPaidMonth(MONTH, [
    { employeeId: await seedEmployee(alice), net: '31000.50', account: true },
    { employeeId: await seedEmployee(bob), net: '20000.00', account: true },
    { employeeId: await seedEmployee(carol), net: '15000.00', account: false },
    { employeeId: await seedEmployee(dave), net: '0.00', account: true },
  ]);
  aliceSlip = slips[0]!;
});
test.afterAll(() => seedPayrollReset(MONTH));

test('an employee sees only their own payslip, shares it as a link anyone can open, and prints it', async ({ page, baseURL, browser }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await signedIn(page, baseURL!, alice);
  await page.goto('/tasks/my-work');
  await expect(page.getByRole('row', { name: /2031-03.*₹31,000\.50/ })).toBeVisible();
  await expect(page.getByText('₹20,000.00')).toHaveCount(0);
  await page.getByRole('button', { name: 'Make a new link to the 2031-03 payslip' }).click();
  const address = await page.getByLabel('Link', { exact: true }).inputValue();
  expect(address).toContain('/l/payslip#token=');
  await noSideways(page);

  // Anyone holding the link reads the payslip: a fresh browser, signed in as nobody.
  const stranger = await browser.newContext({ viewport: { width: 320, height: 800 } });
  const open = await stranger.newPage();
  await open.goto(address);
  await expect(open.getByRole('heading', { name: 'Payslip for 2031-03' })).toBeVisible();
  await expect(open.getByText('₹31,000.50').first()).toBeVisible();
  await noSideways(open);
  await stranger.close();

  // The printout is made by the server, for the person it belongs to.
  const printed = await page.request.get(`/api/payroll/payslips/${aliceSlip}/pdf?input=${encodeURIComponent(JSON.stringify({ paper: 'a4' }))}`);
  expect(printed.status()).toBe(200);
  expect(printed.headers()['content-type']).toContain('application/pdf');
});

test('another employee is refused alice’s payslip, its link and its printout', async ({ baseURL }) => {
  const api = await apiSignIn(baseURL!, bob.email);
  const input = encodeURIComponent(JSON.stringify({ paper: 'a4' }));
  const made = await api.post(`/api/me/payslips/${aliceSlip}/links`, { data: {}, headers: { 'idempotency-key': randomUUID() } });
  expect(made.status(), await made.text()).toBe(404);
  expect((await api.get(`/api/payroll/payslips/${aliceSlip}/pdf?input=${input}`)).status()).toBe(404);
  const mine = (await (await api.get('/api/me/payslips')).json()) as { items: { id: string }[] };
  expect(mine.items.map((i) => i.id)).not.toContain(aliceSlip);
  await api.dispose();
});

test('accounts’ bank list totals the net pay, leaves out nil pay and names who has no account', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await signedIn(page, baseURL!, admin);
  await page.goto('/hr/payroll');
  await page.getByRole('button', { name: `Bank list for ${MONTH}` }).click();
  await expect(page.getByText('Total to transfer: ₹51,000.50')).toBeVisible();
  await expect(page.getByText(`E2E Slip Carol ${R}`, { exact: false }).first()).toBeVisible();
  await expect(page.getByRole('row', { name: new RegExp(`E2E Slip Dave ${R}`) })).toHaveCount(0);
  await expect(page.getByRole('row', { name: /123456789012/ })).toHaveCount(2);
  await noSideways(page);
});
