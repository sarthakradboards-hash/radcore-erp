// RAD-216 (ADR-014 §6): a month run for two employees by one admin, approved by the owner (never the person who ran it),
// and paid by a third person. Everyone is present every day of last month, so a month's salary is exact whatever its length. The pages run at 320 px.
import { randomBytes, randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { apiSession, changePerson, lastMonth, seedBooksOpen, seedPaidEmployee, seedPayrollReset, seedPerson, seedSetting, seedStatutoryConfirmed, type Person } from './people.ts';
import { monthText } from '../apps/web/lib/month.ts';

test.describe.configure({ mode: 'serial', timeout: 90_000 });

const MONTH = lastMonth();
const SAID = monthText(MONTH); // as the screens say it
const R = randomBytes(3).toString('hex').toUpperCase();
let maker: Person;
let owner: Person;
let payer: Person;

async function signedIn(page: Page, baseURL: string, who: Person): Promise<void> {
  const a = await apiSession(baseURL, who.email);
  await changePerson(page, (await a.storageState()).cookies);
  await a.dispose();
}
const noSideways = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

test.beforeAll(async () => {
  await seedPayrollReset(MONTH);
  await seedPayrollReset('2025-05'); // the zero payslip's month: a waiting one left by a retry would be taken as the first test's
  maker = await seedPerson('admin', { name: `E2E Payroll Maker ${R}` });
  owner = await seedPerson('owner', { name: `E2E Payroll Owner ${R}` });
  payer = await seedPerson('admin', { name: `E2E Payroll Payer ${R}` });
  await seedPaidEmployee(await seedPerson('stores', { name: `E2E Payroll One ${R}` }), '31000.00', MONTH);
  await seedPaidEmployee(await seedPerson('stores', { name: `E2E Payroll Two ${R}` }), '15500.00', MONTH);
  await seedSetting('hr.rules_confirmed', true);
  await seedStatutoryConfirmed();
  await seedBooksOpen(MONTH);
});

test.describe(() => {
  // 422: a refusal the test stands in for (a payment too small to record).
  test.use({ expectedStatuses: [422] });
  test('a month is run, approved by someone else, and paid by a third person', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await signedIn(page, baseURL!, maker);
    await page.goto('/hr/payroll');
    // The page hydrates before the button works: wait for the months table, then fill.
    await expect(page.getByRole('table', { name: 'Payroll months' })).toBeVisible();
    await seedStatutoryConfirmed();
    await page.getByLabel('Month', { exact: true }).fill(MONTH);
    await expect(page.getByRole('button', { name: 'Prepare the month' })).toBeEnabled();
    await page.getByRole('button', { name: 'Prepare the month' }).click();
    const slips = page.getByRole('table', { name: `Payslips for ${SAID}` });
    // One: 31,000 less PF 1,800 (not under ESIC). Two: 15,500 less PF 1,800 and ESIC 117 (rounded up from 116.25).
    await expect(slips.getByRole('row', { name: new RegExp(`E2E Payroll One ${R}.*31,000\\.00.*29,200\\.00`) })).toBeVisible();
    await expect(slips.getByRole('row', { name: new RegExp(`E2E Payroll Two ${R}.*15,500\\.00.*13,583\\.00`) })).toBeVisible();
    await noSideways(page);

    // The person who ran it is refused as approver.
    const api = await apiSession(baseURL!, maker.email);
    const pending = (await (await api.get(`/api/approvals/payroll-month?input=${encodeURIComponent('{"filter":{},"limit":200}')}`)).json()) as { items: { id: string }[] };
    const id = pending.items[0]?.id ?? '';
    const shown = (await (await api.get(`/api/approvals/payroll-month/${id}?input=${encodeURIComponent(JSON.stringify({ id }))}`)).json()) as { versionHash: string };
    const own = await api.post(`/api/approvals/payroll-month/${id}/decision`, { headers: { 'idempotency-key': randomUUID() }, data: { id, decision: 'approve', versionHash: shown.versionHash } });
    expect(own.status()).toBe(422);
    expect(((await own.json()) as { code: string }).code).toBe('own_request');
    await api.dispose();

    // The owner approves exactly what's shown.
    await signedIn(page, baseURL!, owner);
    await page.goto('/hr/pay-approvals');
    await expect(page.getByRole('table', { name: 'Payroll months waiting' })).toContainText(new RegExp(`${SAID} · \\d+ (person|people) · ₹`));
    await page.getByRole('table', { name: 'Payroll months waiting' }).getByRole('button', { name: new RegExp(`^Review change [0-9]+, by E2E Payroll Maker ${R}`) }).click();
    await expect(page.locator('dl[aria-label="The change"]').filter({ hasText: `E2E Payroll Two ${R}` })).toBeVisible();
    await noSideways(page);
    await page.getByRole('button', { name: 'Approve and post', exact: true }).click();
    await page.getByRole('dialog', { name: 'Approve and post this payroll month?' }).getByRole('button', { name: 'Approve and post' }).click();
    await expect(page.getByText('Approved.', { exact: true })).toBeVisible();

    // A third person pays it from Cash, and the month is paid.
    await signedIn(page, baseURL!, payer);
    await page.goto('/hr/payroll-payments');
    await page.getByRole('button', { name: `Pay what’s left for ${SAID}` }).click();
    await page.getByLabel('Pay from').selectOption({ label: 'Cash' });
    // A refused small payment says who can record it. Stood in for: this payer may see pay, so the server wouldn't refuse them.
    const payments = '**/api/payroll/months/*/payments';
    await page.route(payments, (route) => route.fulfill({ status: 422, json: { code: 'batch_too_small', message: 'no', issues: [], requestId: '' } }));
    await page.getByRole('dialog').getByRole('button', { name: 'Pay what’s left' }).click();
    await expect(page.getByRole('dialog')).toContainText('Someone who may both pay payroll and see pay can record a smaller one');
    await page.unroute(payments);
    await page.getByRole('dialog').getByRole('button', { name: 'Pay what’s left' }).click();
    await expect(page.getByRole('table', { name: 'Payroll months' }).getByRole('row', { name: new RegExp(`${SAID}.*Paid`) })).toBeVisible();
    await noSideways(page);
  });
});

test('a month nobody can be paid for is not made, and a payslip of nothing says why', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await signedIn(page, baseURL!, maker);
  await page.goto('/hr/payroll');
  const box = page.getByLabel('Month', { exact: true });
  await expect(box).toBeEnabled();
  // No salary had started: everyone is left out, each a link to their page, and no month appears.
  await box.fill('2001-01');
  await page.getByRole('button', { name: 'Prepare the month' }).click();
  const told = page.getByRole('alert').filter({ hasText: 'so no month was made' });
  await expect(told).toContainText(/(1 person has|people have) no salary/);
  await expect(told.getByRole('link', { name: new RegExp(`E2E Payroll One ${R}`) })).toHaveAttribute('href', /\/hr\/employees\//);
  await expect(page.getByRole('table', { name: 'Payroll months' })).not.toContainText(monthText('2001-01'));
  // A salary but no attendance: the payslip of nothing says why. May 2025 is before every seeded day.
  await box.fill('2025-05');
  await page.getByRole('button', { name: 'Prepare the month' }).click();
  await expect(page.getByRole('table', { name: `Payslips for ${monthText('2025-05')}` }).getByRole('row', { name: new RegExp(`E2E Payroll One ${R}`) }))
    .toContainText(`No paid days in ${monthText('2025-05')}`);
  await expect(page.getByRole('table', { name: 'Payroll months' }).getByRole('row', { name: new RegExp(monthText('2025-05')) })).toContainText('Waiting for someone else to approve it');
  await noSideways(page);
  await seedPayrollReset('2025-05');
});

test('someone who may pay payroll but not prepare it isn’t offered Prepare', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, await seedPerson('accounts', { name: `E2E Payroll Books ${R}` }));
  await page.goto('/hr/payroll');
  await expect(page.getByRole('table', { name: 'Payroll months' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Prepare the month' })).toHaveCount(0);
});

test('both gates on approval are said before Prepare, each with its page', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await signedIn(page, baseURL!, maker);
  // Stood in for: switching the shared rules and rates off would stop the other specs' approvals. tools/payroll-run reads the real answer.
  let open = true;
  await page.route(/\/api\/payroll\/checks(\?|$)/, (route) => route.fulfill({ json: open
    ? { rulesConfirmed: false, missing: ['PF rates'], noState: [{ employeeId: payer.id, name: 'E2E No State' }] }
    : { rulesConfirmed: true, missing: [], noState: [] } }));
  await page.goto('/hr/payroll');
  await expect(page.getByRole('status').filter({ hasText: 'pay rules haven’t been confirmed' }).getByRole('link', { name: 'Open settings' })).toHaveAttribute('href', '/admin/settings');
  await expect(page.getByRole('status').filter({ hasText: 'Missing or not confirmed: PF rates' }).getByRole('link', { name: 'Open the rates' })).toHaveAttribute('href', '/hr/statutory');
  await expect(page.getByRole('status').filter({ hasText: 'No work state' }).getByRole('link', { name: 'E2E No State' })).toHaveAttribute('href', /\/hr\/employees\//);
  await noSideways(page);
  open = false;
  const answered = page.waitForResponse(/\/api\/payroll\/checks/);
  await page.reload();
  await answered;
  await expect(page.getByRole('table', { name: 'Payroll months' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: /can’t be approved|can be approved/ })).toHaveCount(0);
});

test('the rates page lists PF, ESIC, professional tax and LWF, each with a Confirm until a person confirms it', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await signedIn(page, baseURL!, maker);
  await page.goto('/hr/statutory');
  await expect(page.getByRole('table', { name: 'PF rates' })).toBeVisible();
  for (const name of ['ESIC rates', 'Professional tax slabs', 'LWF rates']) await expect(page.getByRole('table', { name })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Professional tax slabs' }).getByRole('button', { name: /^Confirm Professional tax slabs, State .+, / }).first()).toBeVisible();
  // Figures and places as a person reads them, and each title said once: the caption is for screen readers (RAD-277).
  const pf = page.getByRole('table', { name: 'PF rates' });
  await expect(pf).toContainText('₹15,000.00');
  await expect(pf).not.toContainText('000000');
  await expect(pf.locator('caption')).toHaveCSS('width', '1px');
  await expect(pf.getByRole('columnheader', { name: 'Employer EPS %' })).toBeVisible(); // on a phone too
  await expect(page.getByRole('table', { name: 'Professional tax slabs' })).toContainText('Maharashtra');
  // The add dialog checks its fields on the page before asking the server.
  await expect(page.getByRole('region', { name: 'PF rates' })).toHaveCount(1); // the section, not its table's scroller too
  await page.getByRole('region', { name: 'PF rates' }).getByRole('button', { name: 'Add a row' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Add a row' }).click();
  await expect(dialog.getByText('Enter a date')).toBeVisible();
  await expect(dialog.getByText('Enter a percentage like 12 or 3.67').first()).toBeVisible();
  await noSideways(page);
});
