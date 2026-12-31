// RAD-271: an employee is added from the Employees list, without Hiring; the list is searched by code or name and shows
// Active or Left, with that choice in the address so the menu link, Back and a reload agree with it.
import { randomBytes, randomUUID } from 'node:crypto';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, changePerson, seedPerson, seedRole, stateFor } from './people.ts';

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
  // Half a date reads as empty: refused on the box, not saved as none. One digit, then Enter, is the case Firefox let by.
  await dialog.getByLabel('Joining date').pressSequentially('1');
  await dialog.getByLabel('Joining date').press('Enter');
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
  page.once('dialog', (d) => void d.accept()); // the refused entry is unsaved, so closing asks (RAD-277)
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

// Half a date, then Enter: Firefox marks it bad only once the box is left. Then each field is corrected on the employee's page.
test('an employee’s details are corrected on their page, sending only what changed', async ({ page, browserName, pageProblems }) => {
  const u = randomBytes(3).toString('hex').toUpperCase();
  const dialog = page.getByRole('dialog');
  const facts = page.locator('.admin-fact-cards');
  const make = async (code: string) => {
    await page.goto('/hr/employees');
    await page.getByRole('button', { name: 'Add employee' }).first().click();
    await dialog.getByLabel('Employee code').fill(code);
    await dialog.getByLabel('Name').fill(`Before ${code}`);
    await dialog.getByRole('button', { name: 'Add employee' }).click();
    await expect(page.getByRole('heading', { name: `Before ${code}` })).toBeVisible();
  };
  await make(`ED1-${u}`);
  await make(`ED2-${u}`);
  const edit = () => page.getByRole('button', { name: 'Edit', exact: true }).click();
  const save = () => dialog.getByRole('button', { name: 'Save changes' }).click();

  await edit();
  await dialog.getByLabel('Employee code').fill(`ed1-${u}`);
  await save();
  await expect(dialog.getByLabel('Employee code')).toHaveAccessibleDescription(/Choose another code/);
  expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: PATCH .*\/api\/hr\/employees\//)]);
  await dialog.getByLabel('Employee code').fill(`ED3-${u}`);
  await dialog.getByLabel('Name').fill(`After ${u}`);
  await dialog.getByLabel('Phone', { exact: true }).fill('9876543210');
  await dialog.getByLabel('Designation').fill('Fitter');
  // WebKit's date box here is a plain text box, so half a date is refused as not a date.
  if (browserName !== 'webkit') {
    await dialog.getByLabel('Joining date').pressSequentially('1');
    await page.keyboard.press('Enter');
    await expect(dialog.getByText('Type the whole date, or leave the box empty.')).toBeVisible();
    await expect(dialog.getByLabel('Joining date')).toBeFocused();
  }
  await dialog.getByLabel('Joining date').fill('2025-05-02');
  await expectAccessible(page);
  await save();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: `After ${u} (ED3-${u})` })).toBeVisible();
  await expect(facts).toContainText('Fitter');
  await expect(facts).toContainText('9876543210');
  await expect(facts).toContainText('02-05-2025');
});

test('without personal data the masked phone is never saved back, and without employees:write there is no Edit', async ({ page, baseURL }) => {
  const u = randomBytes(3).toString('hex').toUpperCase();
  const origin = new URL(baseURL!).origin;
  await seedRole('hr_edit_no_pii', 'E2E edits employees, no personal data', ['session:read', 'employees:read', 'employees:write']);
  await seedRole('hr_no_pii_read', 'E2E reads employees', ['session:read', 'employees:read']);
  const made = await page.request.post('/api/hr/employees', { data: { code: `MK-${u}`, name: `Masked ${u}`, phone: '9876512345' },
    headers: { 'idempotency-key': randomUUID(), origin } });
  expect(made.status(), await made.text()).toBe(200);
  const { id } = await made.json() as { id: string };
  // Every other value the page masks, so "only the designation is sent" covers them all.
  const personal = await page.request.patch(`/api/hr/employees/${id}`, { data: { id, email: `mk.${u.toLowerCase()}@e2e.test`, pan: 'ABCPE1234F',
    uan: '123456789012', esicNumber: '1234567890' }, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(personal.status(), await personal.text()).toBe(200);
  const as = async (role: string) => {
    const api = await apiSignIn(baseURL!, (await seedPerson(role)).email);
    await changePerson(page, (await api.storageState()).cookies);
    await api.dispose();
    await page.goto(`/hr/employees/${id}`);
    await expect(page.getByRole('heading', { name: new RegExp(`MK-${u}`) })).toBeVisible();
  };

  await as('hr_edit_no_pii');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Phone', { exact: true })).toHaveValue('');
  await dialog.getByLabel('Designation').fill('Painter');
  const sent = page.waitForRequest((r) => r.method() === 'PATCH');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  // The id is in the path, not the body.
  expect((await sent).postDataJSON()).toEqual({ designation: 'Painter' });
  await expect(dialog).toBeHidden();

  await as('hr_no_pii_read');
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
});

// Saving must never undo what someone else did meanwhile: the form compares with what it opened on, whether or not the page
// has read the employee again behind it (a return to the window does).
test('saving after a colleague’s change sends only what this person typed', async ({ page, baseURL }) => {
  const u = randomBytes(3).toString('hex').toUpperCase();
  const origin = new URL(baseURL!).origin;
  const headers = () => ({ 'idempotency-key': randomUUID(), origin });
  const made = await page.request.post('/api/hr/employees', { data: { code: `CO-${u}`, name: `Opened ${u}` }, headers: headers() });
  expect(made.status(), await made.text()).toBe(200);
  const { id } = await made.json() as { id: string };
  await seedRole('hr_edit_no_pii', 'E2E edits employees, no personal data', ['session:read', 'employees:read', 'employees:write']);
  const colleague = await apiSignIn(baseURL!, (await seedPerson('admin')).email);
  const changed = async (data: Record<string, string>) => {
    const res = await colleague.patch(`/api/hr/employees/${id}`, { data, headers: headers() });
    expect(res.status(), await res.text()).toBe(200);
  };
  const dialog = page.getByRole('dialog');
  const heading = page.locator('#main h1');
  let colleagues = 0;
  /** Opens Edit, has the colleague change name, phone and joining date, then saves a new designation only. */
  const saveAfter = async (readAgain: boolean) => {
    colleagues += 1;
    const name = `Colleague ${colleagues} ${u}`;
    await page.goto(`/hr/employees/${id}`);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(dialog.getByLabel('Name')).toBeVisible();
    await changed({ name, phone: `987650000${colleagues}`, joinedOn: `2025-0${colleagues}-01` });
    if (readAgain) {
      await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
      await expect(heading).toContainText(name);
    }
    await dialog.getByLabel('Designation').fill(`Role ${colleagues}`);
    const sent = page.waitForRequest((r) => r.method() === 'PATCH');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    expect((await sent).postDataJSON()).toEqual({ designation: `Role ${colleagues}` });
    await expect(dialog).toBeHidden();
    await expect(heading).toContainText(name);
  };

  await saveAfter(false);
  await saveAfter(true);
  // Someone who sees the phone only masked.
  const api = await apiSignIn(baseURL!, (await seedPerson('hr_edit_no_pii')).email);
  await changePerson(page, (await api.storageState()).cookies);
  await api.dispose();
  await saveAfter(false);
  await saveAfter(true);
  await colleague.dispose();
});

// The next code is offered in Add employee. A box the person changed is left alone, a failed read offers nothing, and a
// code taken meanwhile gets the next one beside the box.
test('Add employee offers the next code, and never over what the person did', async ({ page, baseURL, pageProblems }) => {
  const u = randomBytes(3).toString('hex').toUpperCase();
  let release = () => {};
  let answer: 'late' | 'now' | 'fail' = 'late';
  const held = new Promise<void>((done) => { release = done; });
  await page.route('**/api/hr/employee-code*', async (route) => {
    if (answer === 'fail') return route.abort();
    if (answer === 'late') await held;
    return route.fulfill({ json: { code: 'EMP-010' } });
  });
  await page.goto('/hr/employees');
  const dialog = page.getByRole('dialog');
  const box = dialog.getByLabel('Employee code');
  const open = () => page.getByRole('button', { name: 'Add employee' }).first().click();

  // Typed, then cleared, before the answer: it stays empty.
  await open();
  await box.fill('MINE-1');
  await box.fill('');
  const answered = page.waitForResponse('**/api/hr/employee-code*');
  release();
  await answered;
  await page.waitForTimeout(500); // long enough for the answer to have been drawn
  await expect(box).toHaveValue('');

  answer = 'now';
  await page.reload();
  await open();
  await expect(box).toHaveValue('EMP-010');
  // Only offered, so closing asks nothing.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await open();
  await expect(box).toHaveValue('EMP-010');
  await expect(box).toBeFocused();
  // The offer is selected a frame after it lands.
  await expect.poll(() => box.evaluate((el: HTMLInputElement) => (el.selectionEnd ?? 0) - (el.selectionStart ?? 0))).toBe('EMP-010'.length);
  await page.keyboard.type('X');
  await expect(box).toHaveValue('X');

  // Taken: the next one is offered beside the box, and what was typed stays.
  const made = await page.request.post('/api/hr/employees', { data: { code: `TK-${u}`, name: `Taken ${u}` },
    headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL!).origin } });
  expect(made.status(), await made.text()).toBe(200);
  await box.fill(`TK-${u}`);
  await dialog.getByLabel('Name').fill(`Second ${u}`);
  await dialog.getByRole('button', { name: 'Add employee' }).click();
  await expect(box).toHaveAccessibleDescription(/Choose another code/);
  await expect(box).toHaveValue(`TK-${u}`);
  await dialog.getByRole('button', { name: 'Use EMP-010' }).click();
  await expect(box).toHaveValue('EMP-010');
  await expect(box).toBeFocused();
  expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: POST .*\/api\/hr\/employees$/)]);

  // A failed read offers nothing, not even the last answer.
  page.once('dialog', (d) => void d.accept());
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  answer = 'fail';
  await open();
  await page.waitForTimeout(4000); // the read and its retries
  await expect(box).toHaveValue('');
  pageProblems.splice(0);
});
