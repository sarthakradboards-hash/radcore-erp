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
  const form = page.getByRole('dialog', { name: 'Edit employee' });
  const facts = page.locator('.admin-fact-cards');
  const edit = () => page.getByRole('button', { name: 'Edit', exact: true }).click();
  const save = () => form.getByRole('button', { name: 'Save changes' }).click();
  await edit();
  await form.getByLabel('Works in', { exact: true }).selectOption({ label: 'Maharashtra' });
  await form.getByLabel('PAN', { exact: true }).fill('ABCPE1234F');
  await form.getByLabel('PF UAN', { exact: true }).fill('12345');
  await save();
  await expect(form.getByText('A UAN is 12 digits')).toBeVisible();
  await form.getByLabel('PF UAN', { exact: true }).fill('123456789012');
  await form.getByLabel('ESIC number', { exact: true }).fill('1234567890');
  await form.getByLabel('Email', { exact: true }).fill(`stat.${R.toLowerCase()}@e2e.test`);
  await save();
  await expect(form).toBeHidden();
  await expect(facts.getByText('Maharashtra')).toBeVisible();
  await expect(facts.getByText('ABCPE1234F')).toBeVisible();
  await expect(facts.getByText('123456789012')).toBeVisible();
  await expect(facts.getByText(`stat.${R.toLowerCase()}@e2e.test`)).toBeVisible();
  // A ticked Remove clears just that one (RAD-219, RAD-238); the others stay.
  await edit();
  await form.getByLabel('Remove the saved PF UAN').check();
  await form.getByLabel('Remove the saved Email').check();
  const sent = page.waitForRequest((r) => r.method() === 'PATCH');
  await save();
  expect((await sent).postDataJSON()).toEqual({ uan: null, email: null });
  await expect(facts.getByText('123456789012')).toHaveCount(0);
  await expect(facts.getByText(`stat.${R.toLowerCase()}@e2e.test`)).toHaveCount(0);
  await expect(facts.getByText('ABCPE1234F')).toBeVisible();
  // Remove ticked over a newly typed number is refused in words, not taken as the removal (RAD-277).
  await edit();
  await form.getByLabel('ESIC number', { exact: true }).fill('9999999999');
  await form.getByLabel('Remove the saved ESIC number').check();
  await save();
  await expect(form.getByLabel('ESIC number', { exact: true })).toHaveAccessibleDescription(/Remove is ticked as well/);
  await expect(form).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});
