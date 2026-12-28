// RAD-170 (on RAD-167's #766; ADR-009 §14): the parallel month's daily compare in a real browser, the real API and
// worker: six made-up exports uploaded, the day compared, a sale only Vyapar has listed as needing a reason. By
// keyboard at the end, and at phone width. Party and amounts are synthetic.
import { randomUUID } from 'node:crypto';
import { formatDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.describe.configure({ timeout: 180_000 });
test.use({ storageState: stateFor('accounts') });

// A day nothing else in the suite writes to, so this compare's rows aren't pushed past the table's first page.
const day = '2024-01-15';
const party = `E2E Compare ${randomUUID().slice(0, 6)}`;
const bill = 'Type,Date,Number,Party,Taxable,CGST,SGST,IGST,Cess';
const FILES: readonly (readonly [string, string])[] = [
  ['Sales register', `${bill},Round Off\nSale,${day},V-1,${party},1000,90,90,0,0,0`],
  ['Purchase register', bill],
  ['Day book', 'Type,Date,Number,Party,Account,Amount'],
  ['Party balances', `Party,Receivable,Payable\n${party},1180,0`],
  ['Cash and bank balances', 'Account,Balance'],
  ['Stock summary', `Item,Quantity,Value\n${party} item,1,500`],
];

test('a day’s six exports are compared, and what only Vyapar has needs a reason', async ({ page, pageProblems, baseURL }) => {
  await page.goto('/accounts/vyapar/compare');
  await page.getByRole('button', { name: 'Compare', exact: true }).click(); // no file yet
  await expect(page.getByText('Choose the file first', { exact: false })).toHaveCount(FILES.length);
  for (const [label, csv] of FILES) {
    const name = `${label}.csv`;
    await page.getByLabel(label).setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await expect(page.getByText(`${name} is uploaded.`)).toBeVisible({ timeout: 45_000 });
  }
  await page.getByLabel('Day', { exact: true }).fill(day);
  await page.getByRole('button', { name: 'Compare', exact: true }).press('Enter');

  await expect(page.getByRole('heading', { level: 1, name: `Compare of ${formatDate(day)}` })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole('status').filter({ hasText: /^Compared$/ })).toBeVisible({ timeout: 60_000 });
  const figures = page.getByRole('table', { name: 'Figures of the day' });
  const only = figures.getByRole('row').filter({ hasText: party }).filter({ hasText: 'Only in Vyapar' });
  await expect(only).toContainText('Needs a reason');
  await expect(page.getByText('stock valuation')).toBeVisible();
  await expectAccessible(page);

  const filter = page.getByLabel('Only differences without a reason');
  await filter.focus();
  await page.keyboard.press('Space');
  await expect(filter).toBeChecked();
  await expect(only).toBeVisible();

  await page.setViewportSize({ width: 320, height: 800 });
  await expect(only).toBeAttached();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  await page.getByRole('link', { name: 'All days' }).press('Enter');
  await expect(page.getByRole('table', { name: 'Days compared' }).getByRole('link', { name: formatDate(day) })).toBeVisible();
  await expectAccessible(page);

  // Uploaded again with a wrong date: refused, and the last good compare stays, said to be that.
  for (const [label, csv] of FILES) {
    const name = `${label} 2.csv`;
    const body = label === 'Sales register' ? csv.replace(day, '2024-01-16') : csv;
    await page.getByLabel(label).setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(body) });
    await expect(page.getByText(`${name} is uploaded.`)).toBeVisible({ timeout: 45_000 });
  }
  await page.getByLabel('Day', { exact: true }).fill(day);
  await page.getByRole('button', { name: 'Compare', exact: true }).press('Enter');
  await expect(page.getByRole('status').filter({ hasText: /^Upload refused/ })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(`This export is of ${day}`)).toBeVisible();
  await expect(page.getByText('The figures below are from the last compare', { exact: false })).toBeVisible();
  await expect(only).toBeAttached();

  // The screen retries while the worker is still checking a file (422 not_ready): that one request only.
  const retried = `HTTP 422: POST ${new URL('/api/reconciliation/compare', baseURL).href}`;
  for (let i = pageProblems.length - 1; i >= 0; i -= 1) if (pageProblems[i] === retried) pageProblems.splice(i, 1);
});
