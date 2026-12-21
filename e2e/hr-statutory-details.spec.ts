// RAD-217 (ADR-014 §2, §8): HR with employees:write enters an employee's work state and PAN, UAN and ESIC number on the profile, at 320 px;
// a bad number is refused on the page. Rerunnable: it saves the same values each time.
import { randomBytes } from 'node:crypto';
import { expect, test } from './fixtures.ts';
import { apiSignIn, seedEmployee, seedPerson } from './people.ts';

const R = randomBytes(3).toString('hex').toUpperCase();

test('an admin sets an employee’s work state and statutory numbers on the profile', async ({ page, baseURL }) => {
  const admin = await seedPerson('admin', { name: `E2E Stat Admin ${R}` });
  const id = await seedEmployee(await seedPerson('stores', { name: `E2E Stat Worker ${R}` }));
  await page.setViewportSize({ width: 320, height: 800 });
  await page.context().clearCookies();
  const a = await apiSignIn(baseURL!, admin.email);
  await page.context().addCookies((await a.storageState()).cookies);
  await a.dispose();
  await page.goto(`/hr/employees/${id}`);
  const form = page.getByRole('region', { name: 'Work state and statutory numbers' });
  await expect(form).toBeVisible();
  await form.getByLabel('Works in', { exact: true }).selectOption({ label: 'Maharashtra' });
  await form.getByLabel('PAN', { exact: true }).fill('ABCPE1234F');
  await form.getByLabel('PF UAN', { exact: true }).fill('12345');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByText('A UAN is 12 digits')).toBeVisible();
  await form.getByLabel('PF UAN', { exact: true }).fill('123456789012');
  await form.getByLabel('ESIC number', { exact: true }).fill('1234567890');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  const facts = page.getByRole('list', { name: 'Facts' }).or(page.locator('dl.admin-facts'));
  await expect(facts.getByText('Maharashtra')).toBeVisible();
  await expect(facts.getByText('ABCPE1234F')).toBeVisible();
  await expect(facts.getByText('123456789012')).toBeVisible();
  // A ticked Remove clears just that number (RAD-219); the others stay.
  await form.getByLabel('Remove the saved PF UAN').check();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(facts.getByText('123456789012')).toHaveCount(0);
  await expect(facts.getByText('ABCPE1234F')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});
