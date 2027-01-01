// RAD-218 (ADR-014 §9): an employee finds their own payslip in My work, shares it as a link that anyone can open and prints it;
// another employee can't touch it; and accounts' bank list totals the net pay, leaving out nil pay and naming a person with no
// account. The month is a fixed past one, made in the database (hr-payroll runs the engine). The employee's pages run at 320 px.
import { randomBytes, randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { apiSignIn, changePerson, seedEmailChange, seedEmployee, seedNoAddressRow, seedPaidMonth, seedPayrollReset, seedPerson, seedUnconfirmedEmployee, type Person } from './people.ts';
import { monthText } from '../apps/web/lib/month.ts';

test.describe.configure({ mode: 'serial' });

const R = randomBytes(3).toString('hex').toUpperCase();
const MONTH = '2031-03';
const SAID = monthText(MONTH); // as the screens say it
let admin: Person;
let alice: Person;
let bob: Person;
let aliceSlip = '';

async function signedIn(page: Page, baseURL: string, who: Person): Promise<void> {
  const a = await apiSignIn(baseURL, who.email);
  await changePerson(page, (await a.storageState()).cookies);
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
test.afterAll(async () => { await seedPayrollReset(MONTH); await seedPayrollReset('2031-04'); });

test('an employee sees only their own payslip, shares it as a link anyone can open, and prints it', async ({ page, baseURL, browser }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await signedIn(page, baseURL!, alice);
  await page.goto('/tasks/my-work');
  await expect(page.getByRole('row', { name: /March 2031.*₹31,000\.50/ })).toBeVisible();
  await expect(page.getByText('₹20,000.00')).toHaveCount(0);
  await page.getByRole('button', { name: 'Make a new link to the March 2031 payslip' }).click();
  const address = await page.getByLabel('Link', { exact: true }).inputValue();
  expect(address).toContain('/l/payslip#token=');
  await noSideways(page);

  // Anyone holding the link reads the payslip: a fresh browser, signed in as nobody.
  const stranger = await browser.newContext({ viewport: { width: 320, height: 800 } });
  const open = await stranger.newPage();
  await open.goto(address);
  await expect(open.getByRole('heading', { name: 'Payslip for March 2031' })).toBeVisible();
  await expect(open.getByText('₹31,000.50').first()).toBeVisible();
  await noSideways(open);
  // The public page keeps its own layout under the shell's page rule, and names no deductions when there are none.
  await expect(open.locator('main#main')).toHaveCSS('display', 'grid');
  await expect(open.getByRole('heading', { name: 'Deductions' })).toHaveCount(0);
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
  await page.getByRole('button', { name: `Bank list for ${SAID}` }).click();
  await expect(page.getByText('Total to transfer: ₹51,000.50')).toBeVisible();
  await expect(page.getByText(`E2E Slip Carol ${R}`, { exact: false }).first()).toBeVisible();
  await expect(page.getByRole('row', { name: new RegExp(`E2E Slip Dave ${R}`) })).toHaveCount(0);
  await expect(page.getByRole('row', { name: /123456789012/ })).toHaveCount(2);
  await noSideways(page);
});

test.describe('confirming an address', () => {
  test.use({ expectedStatuses: [422] }); // the changed address is refused, which is the point
  test('payroll confirms an address before a payslip goes to it: a changed address is shown again, and focus follows', async ({ page, baseURL }) => {
    test.setTimeout(90_000); // a slow laptop: the panel opens, closes, is refused and confirmed in one go
    const name = `E2E Slip Erin ${R}`;
    const erin = await seedUnconfirmedEmployee(name, `old-${R.toLowerCase()}@example.in`);
    await seedNoAddressRow((await seedPaidMonth('2031-04', [{ employeeId: erin, net: '10000.00', account: false }]))[0]!);
    await page.setViewportSize({ width: 320, height: 800 });
    await signedIn(page, baseURL!, admin);
    await page.goto('/hr/payroll');
    await page.getByRole('button', { name: 'Payslip emails for April 2031' }).click();
    const review = page.getByRole('button', { name: `Review address: ${name}` });
    await expect(review).toBeVisible();
    await review.click();
    await expect(page.getByText(`old-${R.toLowerCase()}@example.in`, { exact: false })).toBeVisible();
    await expect(page.getByRole('heading', { name: `Confirm the address for ${name}` })).toBeFocused();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(review).toBeFocused(); // closed without confirming: back where it opened
    await review.click();
    // HR changes it while the panel is open: confirming is refused, and the new address is the one shown.
    await seedEmailChange(erin, `new-${R.toLowerCase()}@example.in`);
    await page.getByRole('button', { name: `Confirm this address: ${name}` }).click();
    await expect(page.getByText('This address changed since you opened it', { exact: false })).toBeVisible();
    await expect(page.getByText(`new-${R.toLowerCase()}@example.in`, { exact: false })).toBeVisible();
    await page.getByRole('button', { name: `Confirm this address: ${name}` }).click();
    await expect(page.getByRole('heading', { name: `Confirm the address for ${name}` })).toHaveCount(0);
    await expect(page.getByRole('button', { name: `Review address: ${name}` })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Payslip emails for April 2031' })).toBeFocused(); // the opener is gone, so the status heading
    await expect(page.getByText('Address confirmed, not sent yet')).toBeVisible();
    await expect(page.getByText('No email address', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: `Add an email address for ${name}` })).toHaveCount(0);
    await expect(page.getByRole('button', { name: `Send: ${name}`, exact: true })).toBeVisible();
    await noSideways(page);
  });
});

test.describe('a role without the payroll months', () => {
  test.use({ expectedStatuses: [403] }); // the list is refused, and the page says so in words
  test('a role without pay keys sees a plain notice on the payroll page, not "could not be loaded"', async ({ page, baseURL }) => {
    await signedIn(page, baseURL!, await seedPerson('operations', { name: `E2E Slip Operations ${R}` }));
    await page.goto('/hr/payroll');
    await expect(page.getByText('Your role isn’t allowed to see the payroll months', { exact: false })).toBeVisible();
    await expect(page.getByText('could not be loaded', { exact: false })).toHaveCount(0);
  });
});
