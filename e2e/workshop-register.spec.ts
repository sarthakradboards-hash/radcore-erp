// RAD-189 (ADR-011 §11, M6-W10): the job register narrows by search, open or closed, warranty, days open and the dates a
// job came in, sorts by received, and lets the person choose columns. The model, type and jobs are new each run.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { APIRequestContext } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedReadyFile } from './people.ts';

const R = randomUUID().slice(0, 6).toUpperCase();
const phone = () => `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;
let api: APIRequestContext;
const numbers: Record<'plain' | 'covered', string> = { plain: '', covered: '' };

async function send<T>(method: 'post' | 'put', url: string, data: unknown): Promise<T> {
  const r = await api[method](`/api${url}`, { headers: { 'idempotency-key': randomUUID() }, data });
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()) as T;
}

test.beforeAll(async ({ baseURL }) => {
  api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Register ${R}` })).email);
  const { id: categoryId } = await send<{ id: string }>('post', '/item-categories', { name: `E2E register ${R}` });
  const { id: itemId } = await send<{ id: string }>('post', '/items', { sku: `E2E-${R}-G`, name: `E2E gizmo ${R}`, categoryId, hsn: '8714', unit: 'NOS',
    barcode: null, serialised: false, hasChassis: false, purchasePrice: null });
  const { id: typeId } = await send<{ id: string }>('post', '/service/product-types', { name: `E2E gizmo type ${R}` });
  await send('put', `/service/models/${itemId}`, { productTypeId: typeId, warrantyMonths: 12 });
  const intake = async (warranty: 'warranty' | 'non_warranty') => (await send<{ number: string }>('post', '/jobs', {
    partyId: null, customer: { phone: phone(), name: 'Asha Rao', email: null, pincode: '411001', city: 'Pune' }, itemId, modelText: null,
    productTypeId: null, serialNo: `SN-${R}-${warranty}`, colour: null, issue: `Register ${R} ${warranty}`, note: null, itemsLeft: [], warranty,
    warrantyReason: warranty === 'warranty' ? 'Goodwill' : null, photoIds: [], customerSignatureId: await seedReadyFile('job_signature'),
    receiverSignatureId: await seedReadyFile('job_signature') })).number;
  numbers.plain = await intake('non_warranty');
  numbers.covered = await intake('warranty');
});
test.afterAll(async () => { await api?.dispose(); });
test.beforeEach(async ({ page }) => { await page.context().addCookies((await api.storageState()).cookies); });

test('the register narrows by search, state, warranty, days open and dates, and the columns are the person’s choice', async ({ page }) => {
  await page.goto('/workshop/register');
  await expect(page.getByRole('heading', { level: 1, name: 'Job register' })).toBeVisible();
  const table = page.getByRole('table', { name: 'Job register' });
  await page.getByRole('searchbox', { name: 'Search by Service No, serial, model or issue' }).fill(`Register ${R}`);
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(table.getByRole('row')).toHaveCount(3); // the header and both jobs
  await expectAccessible(page);

  // Warranty narrows to the one under it.
  await page.getByRole('combobox', { name: 'Warranty' }).selectOption('warranty');
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(table.getByRole('link', { name: numbers.covered })).toBeVisible();
  await expect(table.getByRole('link', { name: numbers.plain })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Warranty' }).selectOption('');
  await expect(table.getByRole('row')).toHaveCount(3);

  // Open shows both; Closed shows none yet.
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(table.getByRole('row')).toHaveCount(3);
  await page.getByRole('button', { name: 'Closed', exact: true }).click();
  await expect(page.getByText('No jobs match.')).toBeVisible();
  await page.getByRole('button', { name: 'All jobs' }).click();

  // Days open: both are new, so green; amber has none. The dates they came in: today has both, a later day none.
  await page.getByRole('combobox', { name: 'Days open' }).selectOption('amber');
  await expect(page.getByText('No jobs match.')).toBeVisible();
  await page.getByRole('combobox', { name: 'Days open' }).selectOption('green');
  await expect(table.getByRole('row')).toHaveCount(3);
  await page.getByRole('combobox', { name: 'Days open' }).selectOption('');
  await page.getByLabel('In from').fill('2999-01-01');
  await expect(page.getByText('No jobs match.')).toBeVisible();
  await page.getByLabel('In from').fill('');
  // A reversed range is said to be one.
  await page.getByLabel('In from').fill('2999-01-01');
  await page.getByLabel('In to').fill('2000-01-01');
  await expect(page.getByText('is after the “In to” date')).toBeVisible();
  await page.getByLabel('In to').fill('');
  await page.getByLabel('In from').fill('');
  await expect(table.getByRole('row')).toHaveCount(3);

  // Columns: the serial number is not shown until chosen. Received sorts, and the newest is first.
  await expect(table.getByRole('columnheader', { name: 'Serial number' })).toHaveCount(0);
  await page.getByText('Columns', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'Serial number' }).check();
  await expect(table.getByRole('cell', { name: `SN-${R}-warranty` })).toBeVisible();
  await expect(table.getByRole('row').nth(1)).toContainText(numbers.covered);
  await table.getByRole('columnheader', { name: 'Received' }).getByRole('button').click();
  await expect(table.getByRole('row').nth(1)).toContainText(numbers.plain);
  // The choice is remembered: after a reload the serial number is still shown.
  await page.reload();
  await expect(table.getByRole('columnheader', { name: 'Serial number' })).toBeVisible();
  await page.getByText('Columns', { exact: true }).click();
  await expect(page.getByRole('group', { name: /Show these columns/ }).getByRole('checkbox', { name: 'Serial number' })).toBeChecked();
});

test('the export is behind its own key: a file for the one who holds jobs:reports, no button for the counter', async ({ page, baseURL, browser }) => {
  test.setTimeout(120_000);
  await page.goto('/workshop/register');
  await page.getByRole('searchbox', { name: 'Search by Service No, serial, model or issue' }).fill(`Register ${R}`);
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByRole('table', { name: 'Job register' }).getByRole('row')).toHaveCount(3);
  // The payment filter is for jobs:reports too: no job here has a bill, so none is paid up or owing.
  await page.getByLabel('Payment').selectOption('unpaid');
  await expect(page.getByRole('table', { name: 'Job register' }).getByRole('link', { name: numbers.plain })).toHaveCount(0);
  await page.getByLabel('Payment').selectOption('');
  await expect(page.getByRole('table', { name: 'Job register' }).getByRole('row')).toHaveCount(3);
  await page.getByRole('button', { name: 'Export as CSV' }).click();
  await expect(page.getByText('The file is ready.')).toBeVisible({ timeout: 60_000 });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download the CSV file' }).click();
  const csv = readFileSync((await (await download).path()), 'utf8');
  expect(csv).toContain('Service No,Stage,Customer,Model');
  expect(csv).toContain(numbers.plain);
  expect(csv).toContain(numbers.covered);

  // The counter sees the register (jobs:read) but holds no jobs:reports, so no export.
  const counter = await apiSignIn(baseURL!, (await seedPerson('counter', { name: `E2E Counter ${R}` })).email);
  const ctx = await browser.newContext({ storageState: await counter.storageState() });
  try {
    const other = await ctx.newPage();
    await other.goto('/workshop/register');
    await expect(other.getByRole('heading', { level: 1, name: 'Job register' })).toBeVisible();
    await expect(other.getByRole('button', { name: 'Export as CSV' })).toHaveCount(0);
    await expect(other.getByLabel('Payment')).toHaveCount(0);
  } finally {
    await ctx.close();
    await counter.dispose();
  }
});

test('the column chooser still works when the browser refuses storage', async ({ page }) => {
  await page.addInitScript(() => {
    const refuse = () => { throw new DOMException('refused', 'SecurityError'); };
    Storage.prototype.getItem = refuse;
    Storage.prototype.setItem = refuse;
  });
  await page.goto('/workshop/register');
  const table = page.getByRole('table', { name: 'Job register' });
  await expect(table.getByRole('columnheader', { name: 'Customer' })).toBeVisible();
  await page.getByText('Columns', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'Serial number' }).check();
  await expect(table.getByRole('columnheader', { name: 'Serial number' })).toBeVisible();
  await page.getByRole('group', { name: /Show these columns/ }).getByRole('checkbox', { name: 'Customer' }).uncheck();
  await expect(table.getByRole('columnheader', { name: 'Customer' })).toHaveCount(0);
});
