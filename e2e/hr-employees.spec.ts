// RAD-271: an employee is added from the Employees list, without Hiring; the list is searched by code or name and shows
// Active or Left, with that choice in the address so the menu link, Back and a reload agree with it.
import { randomBytes, randomUUID } from 'node:crypto';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const R = randomBytes(3).toString('hex').toUpperCase();
const CODE = `E2E-${R}`;
const NAME = `Added person ${R}`;

test('an employee is added, found by code, and listed under Left once they have left', async ({ page, baseURL, pageProblems }) => {
  await page.goto('/hr/employees');
  const table = page.getByRole('table');
  const dialog = page.getByRole('dialog');
  const open = () => page.getByRole('button', { name: 'Add employee' }).first().click();
  const add = () => dialog.getByRole('button', { name: 'Add employee' }).click();

  await open();
  await dialog.getByLabel('Employee code').fill(CODE);
  await dialog.getByLabel('Name').fill(NAME);
  await dialog.getByLabel('Designation').fill('Mechanic');
  // Half a date reads as empty: refused on the box, not saved as none.
  await dialog.getByLabel('Joining date').pressSequentially('1');
  await add();
  await expect(dialog.getByText('Type the whole date, or leave the box empty.')).toBeVisible();
  await dialog.getByLabel('Joining date').fill('2024-04-01');
  await expectAccessible(page);
  await add();
  await expect(page).toHaveURL(/\/hr\/employees\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: NAME })).toBeVisible();
  const id = new URL(page.url()).pathname.split('/').pop()!;

  // A code that is taken, whatever its case, is explained on the code box.
  await page.goto('/hr/employees');
  await open();
  await dialog.getByLabel('Employee code').fill(CODE.toLowerCase());
  await dialog.getByLabel('Name').fill(`Second person ${R}`);
  await add();
  await expect(dialog.getByLabel('Employee code')).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByLabel('Employee code')).toHaveAccessibleDescription(/Choose another code/);
  expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: POST .*\/api\/hr\/employees$/)]);
  await page.keyboard.press('Escape');

  const search = page.getByRole('searchbox', { name: 'Search by code or name' });
  const find = async () => { await search.fill(CODE); await page.getByRole('button', { name: 'Show', exact: true }).click(); };
  await find();
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(table.getByRole('cell', { name: NAME })).toBeVisible();

  const left = await page.request.patch(`/api/hr/employees/${id}`, { data: { id, active: false }, headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL!).origin } });
  expect(left.status(), await left.text()).toBe(200);
  await page.getByRole('button', { name: 'Left', exact: true }).click();
  await expect(page).toHaveURL(/\/hr\/employees\?status=inactive$/);
  await expect(table.getByRole('cell', { name: NAME })).toBeVisible();

  // The address holds the choice: a reload keeps it, and the menu's plain link puts Active back.
  await page.reload();
  const leftButton = page.getByRole('button', { name: 'Left', exact: true });
  await expect(leftButton).toHaveAttribute('aria-pressed', 'true');
  await find();
  await expect(table.getByRole('cell', { name: NAME })).toBeVisible();
  await page.getByRole('navigation', { name: 'Main menu' }).getByRole('link', { name: 'Employees', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Active', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Nothing matches the search').first()).toBeVisible();
  await page.goBack();
  await expect(leftButton).toHaveAttribute('aria-pressed', 'true');

  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
});
