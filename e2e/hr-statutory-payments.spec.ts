// RAD-237 (ADR-014 §7): from an approved month to a paid scheme, in the browser. A month is run and approved (by API, as
// hr-payroll's journey covers the screens), then a person with payroll:pay sees PF owed for it, pays it over from the bank
// with a challan number, sees nothing left, and the journal reads back Dr PF Payable, Cr Bank for that amount. Then the
// payment is cancelled on its own screen and the figure is owed again. The page runs at 320 px.
import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { apiSession, changePerson, lastMonth, seedBooksOpen, seedPaidEmployee, seedPayrollReset, seedPerson, seedSetting, seedStatutoryConfirmed, type Person } from './people.ts';
import { monthText } from '../apps/web/lib/month.ts';

test.describe.configure({ mode: 'serial', timeout: 90_000 });
// The overpayment the first journey tries is refused with a 422, which is what it checks.
test.use({ expectedStatuses: [422] });

// Last month, like hr-payroll and hr-exit, which reset it first: flow-09 locks the books through the month before.
const MONTH = lastMonth();
const SAID = monthText(MONTH); // as the screens say it
// The month's PF row in what is owed. A row drawn as a card reads a value after its column's name, "Month" here.
const PF_DUE = new RegExp(`Select PF (Month )?${SAID}`);
const R = randomBytes(3).toString('hex').toUpperCase();
let maker: Person;
let owner: Person;
let payer: Person;

const q = (input: object) => `?input=${encodeURIComponent(JSON.stringify(input))}`;
const post = (api: APIRequestContext, path: string, data: object) => api.post(`/api${path}`, { headers: { 'idempotency-key': randomUUID() }, data });
async function signedIn(page: Page, baseURL: string, who: Person): Promise<void> {
  const a = await apiSession(baseURL, who.email);
  await changePerson(page, (await a.storageState()).cookies);
  await a.dispose();
}
const noSideways = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

test.beforeAll(async ({ baseURL }) => {
  await seedPayrollReset(MONTH);
  maker = await seedPerson('admin', { name: `E2E Statutory Maker ${R}` });
  owner = await seedPerson('owner', { name: `E2E Statutory Owner ${R}` });
  payer = await seedPerson('admin', { name: `E2E Statutory Payer ${R}` });
  await seedPaidEmployee(await seedPerson('stores', { name: `E2E Statutory One ${R}` }), '31000.00', MONTH);
  await seedPaidEmployee(await seedPerson('stores', { name: `E2E Statutory Two ${R}` }), '31000.00', MONTH);
  await seedSetting('hr.rules_confirmed', true);
  await seedStatutoryConfirmed();
  await seedBooksOpen(MONTH);
  const api = await apiSession(baseURL!, maker.email);
  const made = await post(api, '/payroll/months', { month: MONTH });
  expect(made.status(), await made.text()).toBe(200);
  const id = ((await made.json()) as { id: string }).id;
  await api.dispose();
  const checker = await apiSession(baseURL!, owner.email);
  const pending = (await (await checker.get(`/api/approvals/payroll-month${q({ filter: {}, limit: 200 })}`)).json()) as { items: { id: string; recordId: string }[] };
  const approval = pending.items.find((p) => p.recordId === id)?.id ?? '';
  const shown = (await (await checker.get(`/api/approvals/payroll-month/${approval}${q({ id: approval })}`)).json()) as { versionHash: string };
  const done = await post(checker, `/approvals/payroll-month/${approval}/decision`, { id: approval, decision: 'approve', versionHash: shown.versionHash });
  expect(done.status(), await done.text()).toBe(200);
  await checker.dispose();
});

test('an approved month’s PF is paid over from the bank, and the journal reads back Dr PF Payable, Cr Bank', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await signedIn(page, baseURL!, payer);
  await page.goto('/hr/payroll-payments');
  const dues = page.getByRole('table', { name: 'Owed by scheme and month' });
  const row = dues.getByRole('row', { name: PF_DUE });
  // The page hydrates before its buttons work: the row is there once the figures have arrived.
  await expect(row).toBeVisible();
  const owed = (await row.getByRole('cell').nth(4).innerText()).replace(/[^0-9.]/g, '');
  expect(Number(owed)).toBeGreaterThan(0);
  await noSideways(page);

  await row.getByRole('button', { name: `Pay over PF for ${SAID}` }).click();
  const dialog = page.getByRole('dialog', { name: `Pay over PF for ${SAID}` });
  // Nothing, and then more than is left, are refused in words on the amount, and nothing is posted.
  await dialog.getByLabel('Pay from').selectOption({ label: 'Bank' });
  await dialog.getByLabel('Challan number').fill(`TRRN${R}`);
  await dialog.getByLabel('Amount').fill('');
  await dialog.getByRole('button', { name: 'Pay over' }).click();
  await expect(dialog.getByText('Enter the amount')).toBeVisible();
  await dialog.getByLabel('Amount').fill('0.00');
  await dialog.getByRole('button', { name: 'Pay over' }).click();
  await expect(dialog.getByText('Enter an amount above 0')).toBeVisible();
  await dialog.getByLabel('Amount').fill(String(Number(owed) + 1));
  await dialog.getByRole('button', { name: 'Pay over' }).click();
  await expect(dialog.getByText('That is more than is left to pay. Enter the amount left or less.')).toBeVisible();
  await dialog.getByLabel('Amount').fill(owed);
  await dialog.getByRole('button', { name: 'Pay over' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Owed to the authorities' })).toBeFocused();

  // Nothing is left for PF, and its payment is listed.
  await expect(dues.getByRole('row', { name: PF_DUE }).getByRole('cell').nth(6)).toHaveText(/^₹0\.00$/);
  await expect(dues.getByRole('row', { name: PF_DUE }).getByRole('button')).toHaveCount(0);
  const payments = page.getByRole('table', { name: 'Payments made' });
  await expect(payments.getByRole('row', { name: new RegExp(`SP/.*PF, ${SAID}.*TRRN${R}.*Recorded`) })).toBeVisible();
  await noSideways(page);

  // The journal, read back: the entry's lines are Dr PF Payable and Cr Bank for the amount paid.
  const api = await apiSession(baseURL!, payer.email);
  const list = (await (await api.get(`/api/journal${q({ filter: { kind: 'statutory_payment' }, limit: 5 })}`)).json()) as { items: { id: string }[] };
  const entry = (await (await api.get(`/api/journal/${list.items[0]?.id}${q({ id: list.items[0]?.id })}`)).json()) as { lines: { account: { name: string }; debit: string; credit: string }[] };
  const lines = entry.lines.map((l) => `${l.account.name} ${l.debit} ${l.credit}`).toSorted();
  expect(lines).toEqual([`Bank 0.00 ${owed}`, `PF Payable ${owed} 0.00`]);
  await api.dispose();
});

test('a payment is cancelled on its own screen, and the figure is owed again', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, payer);
  await page.goto('/hr/payroll-payments');
  const payments = page.getByRole('table', { name: 'Payments made' });
  const row = payments.getByRole('row', { name: new RegExp(`PF, ${SAID}.*TRRN${R}`) });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: /^Cancel payment SP\// }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Cancel the payment' }).click();
  await expect(dialog.getByText('Say why')).toBeVisible();
  await dialog.getByLabel('Why it is cancelled').fill('Entered with the wrong challan');
  await dialog.getByRole('button', { name: 'Cancel the payment' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Owed to the authorities' })).toBeFocused();
  await expect(payments.getByRole('row', { name: new RegExp(`PF, ${SAID}.*Cancelled`) })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Owed by scheme and month' }).getByRole('row', { name: PF_DUE })
    .getByRole('button', { name: `Pay over PF for ${SAID}` })).toBeVisible();
});

test('a payment made in another tab shows in the open dialog: nothing is left', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, payer);
  await page.goto('/hr/payroll-payments');
  const open = async (p: Page) => {
    const row = p.getByRole('table', { name: 'Owed by scheme and month' }).getByRole('row', { name: PF_DUE });
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: `Pay over PF for ${SAID}` }).click();
    const dialog = p.getByRole('dialog', { name: `Pay over PF for ${SAID}` });
    await dialog.getByLabel('Pay from').selectOption({ label: 'Bank' });
    return dialog;
  };
  const mine = await open(page);
  await expect(mine.getByText(/is left to pay for this scheme and month/)).toBeVisible();
  // The same month's PF is paid over in another tab.
  const other = await page.context().newPage();
  await other.goto('/hr/payroll-payments');
  const theirs = await open(other);
  await theirs.getByLabel('Challan number').fill(`TRRN${R}B`);
  await theirs.getByRole('button', { name: 'Pay over' }).click();
  await expect(theirs).toBeHidden();
  // This tab's dialog is refused, then shows that nothing is left.
  await mine.getByLabel('Challan number').fill(`TRRN${R}C`);
  await mine.getByRole('button', { name: 'Pay over' }).click();
  await expect(mine.getByText('Nothing is left to pay for this scheme and month')).toBeVisible();
  await other.close();
});

// The page's other lists refuse that role too (403), as they should; this section says why instead of a connection error.
test.describe('without payroll:pay', () => {
  test.use({ expectedStatuses: [403] });
test('someone without payroll:pay is told what the section needs, not that the list could not be loaded', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, await seedPerson('stores'));
  await page.goto('/hr/payroll-payments');
  await expect(page.getByText('Your role isn’t allowed to pay salaries or the PF', { exact: false })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Owed to the authorities' }).getByText('could not be loaded')).toHaveCount(0);
});
});
