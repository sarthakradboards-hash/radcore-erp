// RAD-214 (ADR-014 §4, D-14): an employee clocks in and out from My work; the shift setting makes the clock-in late under
// the default 15 minutes; their manager corrects the day with a reason, and the history shows what it was and why.
import { randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import { monthText } from '../apps/web/lib/month.ts';
import { expect, test } from './fixtures.ts';
import { apiSignIn, changePerson, seedEmployee, seedPerson, seedSetting, type Person } from './people.ts';

const R = randomBytes(3).toString('hex').toUpperCase();
let boss: Person;
let worker: Person;

async function signedIn(page: Page, baseURL: string, who: Person): Promise<void> {
  const a = await apiSignIn(baseURL, who.email);
  await changePerson(page, (await a.storageState()).cookies);
  await a.dispose();
}

// Nothing scrolls the page sideways: a wide table scrolls in its own box (auditor-3 on #697).
const noSideways = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

test.beforeAll(async () => {
  boss = await seedPerson('stores', { name: `E2E Boss ${R}` });
  worker = await seedPerson('stores', { name: `E2E Worker ${R}` });
  await seedEmployee(worker, await seedEmployee(boss));
  // The shift began 30 minutes ago in India time, so the clock-in is late under the default 15 minutes at any hour. Within
  // the first 30 minutes of the day the shift can only start at 00:00, so the allowance drops to 0 to stay late.
  const now = new Date(Date.now() + 5.5 * 3_600_000);
  const start = Math.max(0, now.getUTCHours() * 60 + now.getUTCMinutes() - 30);
  await seedSetting('hr.shift_start', `${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`);
  await seedSetting('hr.late_after_minutes', start === 0 ? 0 : 15);
});

test('a clock-in is late, the manager corrects it with a reason, and the history keeps both', async ({ page, baseURL }) => {
  const ist = new Date(Date.now() + 5.5 * 3_600_000).toISOString();
  const shown = `${ist.slice(8, 10)}-${ist.slice(5, 7)}-${ist.slice(0, 4)}`;

  await page.setViewportSize({ width: 320, height: 800 });
  await signedIn(page, baseURL!, worker);
  await page.goto('/tasks/my-work');
  await page.getByRole('button', { name: 'Clock in' }).click();
  await expect(page.getByText(/Clocked in at .*/)).toBeVisible();
  await expect(page.getByText(/marked late/)).toBeVisible();
  await page.getByRole('button', { name: 'Clock out' }).click();
  await expect(page.getByText(/out at /)).toBeVisible();
  await noSideways(page);

  await signedIn(page, baseURL!, boss);
  await page.goto('/hr/attendance');
  await noSideways(page);
  await expect(page.getByRole('table')).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0); // nothing is done with ticked rows here
  await page.getByRole('link', { name: new RegExp(`E2E Worker ${R}`) }).click();
  await expect(page.getByRole('heading', { name: new RegExp(`E2E Worker ${R}`) })).toBeVisible();
  await expect(page.getByRole('button', { name: `Correct ${shown}` })).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await page.getByRole('button', { name: `Correct ${shown}` }).click();
  await expect(page.getByLabel('Status')).toHaveValue('half_day');
  await page.getByLabel('Status').selectOption('present');
  await page.getByLabel('Marked late').uncheck();
  await page.getByLabel('Reason').fill('Forgot to clock out');
  await page.getByRole('button', { name: 'Save correction' }).click();
  await expect(page.getByText(/Half day → Present: Forgot to clock out.*late mark cleared/)).toBeVisible();
  await noSideways(page);
});

test('a bad month in the address shows this month, not a broken page', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, boss);
  await page.goto('/hr/attendance');
  const link = page.getByRole('link', { name: new RegExp(`E2E Worker ${R}`) });
  const person = (await link.getAttribute('href'))!.split('?')[0]!;
  const now = monthText(new Date(Date.now() + 5.5 * 3_600_000).toISOString());
  for (const bad of ['abc', '2026-13', '2026']) {
    await page.goto(`${person}?month=${bad}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`E2E Worker ${R} · ${now}`);
  }
});
