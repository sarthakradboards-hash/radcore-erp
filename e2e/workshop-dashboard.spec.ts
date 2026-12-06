// RAD-189 (ADR-011 §11, M6-W10): the service dashboard shows the workshop's figures: tiles, charts that each carry a table of
// their figures, and two lists. The model, type and jobs are new each run; other journeys' jobs share the workshop, so the
// figures are checked as at least this run's own.
import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { asSuperuser } from './outside.ts';
import { apiSignIn, seedPerson, seedReadyFile } from './people.ts';

const R = randomUUID().slice(0, 6).toUpperCase();
const phone = () => `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;
let api: APIRequestContext;

async function send<T>(method: 'post' | 'put', url: string, data: unknown): Promise<T> {
  const r = await api[method](`/api${url}`, { headers: { 'idempotency-key': randomUUID() }, data });
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()) as T;
}

test.beforeAll(async ({ baseURL }) => {
  api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Dashboard ${R}` })).email);
  const { id: categoryId } = await send<{ id: string }>('post', '/item-categories', { name: `E2E dashboard ${R}` });
  const { id: itemId } = await send<{ id: string }>('post', '/items', { sku: `E2E-${R}-D`, name: `E2E widget ${R}`, categoryId, hsn: '8714', unit: 'NOS',
    barcode: null, serialised: false, hasChassis: false, purchasePrice: null });
  const { id: typeId } = await send<{ id: string }>('post', '/service/product-types', { name: `E2E widget type ${R}` });
  await send('put', `/service/models/${itemId}`, { productTypeId: typeId, warrantyMonths: 12 });
  for (const n of [1, 2]) {
    await send('post', '/jobs', { partyId: null, customer: { phone: phone(), name: 'Asha Rao', email: null, pincode: '411001', city: 'Pune' }, itemId,
      modelText: null, productTypeId: null, serialNo: `SN-${R}-${n}`, colour: null, issue: `Dashboard ${R} ${n}`, note: null, itemsLeft: [],
      warranty: 'non_warranty', warrantyReason: null, photoIds: [], customerSignatureId: await seedReadyFile('job_signature'),
      receiverSignatureId: await seedReadyFile('job_signature') });
  }
  // Received ten days ago, so the open-8-days list and the deadline alerts hold this run's jobs and the tables are on the page.
  await asSuperuser((db) => db.query("update radcore.job_events set created_at = now() - interval '10 days' where job_id in (select id from radcore.jobs where serial_no like $1)",
    [`SN-${R}-%`]), true);
});
test.afterAll(async () => { await api?.dispose(); });
test.beforeEach(async ({ page }) => { await page.context().addCookies((await api.storageState()).cookies); });

test('the dashboard counts the open jobs, the weeks and the stages, each chart with its table', async ({ page }) => {
  await page.goto('/workshop/dashboard');
  await expect(page.getByRole('heading', { level: 1, name: 'Service dashboard' })).toBeVisible();
  await expect(page.getByText('Open jobs').first()).toBeVisible();
  await expect(page.getByText('Estimates to prepare').first()).toBeVisible();

  // The weeks' table: eight rows, and the weeks together received at least this run's two jobs (they came in ten days ago,
  // which is this week or last by the day the run is on).
  const weeks = page.getByRole('table', { name: 'Received and handed back, by week' });
  await expect(weeks.getByRole('row')).toHaveCount(9);
  const received = await weeks.getByRole('row').evaluateAll((rows) => rows.map((r) => Number(r.querySelector('td')?.textContent)));
  expect(received.filter((n) => !Number.isNaN(n)).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(2);

  // The stages' table: Diagnosis holds at least those two.
  const stages = page.getByRole('table', { name: 'Open jobs by stage' });
  const diagnosis = stages.getByRole('row', { name: /^Diagnosis/ });
  expect(Number(await diagnosis.getByRole('cell').first().textContent())).toBeGreaterThanOrEqual(2);
  await expect(page.getByRole('table', { name: 'Open jobs by product type' })).toBeAttached();
  await expect(page.getByRole('heading', { name: 'Open 8 days or more' })).toBeVisible();
  await expect(page.getByText('Overdue jobs').first()).toBeVisible();
  // The money is for jobs:reports: the admin has it.
  await expect(page.getByText('Owed on bills').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Owing on a bill' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Revenue, jobs handed back' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Deadline alerts' })).toBeVisible();
  await expect(page.getByText('Technicians, last 8 weeks', { exact: true })).toBeVisible();
  await expectAccessible(page);
});

test('the technician figures are for jobs:reports: the counter sees the rest', async ({ baseURL, browser }) => {
  const counter = await apiSignIn(baseURL!, (await seedPerson('counter', { name: `E2E Counter ${R}` })).email);
  const ctx = await browser.newContext({ storageState: await counter.storageState() });
  try {
    const page = await ctx.newPage();
    await page.goto('/workshop/dashboard');
    await expect(page.getByRole('heading', { name: 'Deadline alerts' })).toBeVisible();
    await expect(page.getByText('Technicians, last 8 weeks', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Owed on bills')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Revenue, jobs handed back' })).toHaveCount(0);
  } finally {
    await ctx.close();
    await counter.dispose();
  }
});

// A fresh context, with the dashboard the first page it loads: a page another test already visited could hold the kit's CSS.
test('at 320 px the dashboard does not scroll sideways: its tables scroll inside their own region', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL: baseURL!, storageState: await api.storageState(), viewport: { width: 320, height: 800 } });
  try {
    const page = await context.newPage();
    await page.goto('/workshop/dashboard');
    await expect(page.getByRole('heading', { name: 'Deadline alerts' })).toBeVisible();
    const [wide, narrow] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    expect(wide).toBeLessThanOrEqual(narrow);
    // And each table sits in a region that scrolls on its own: without the kit's table CSS it would not.
    const regions = await page.locator('.kit-table-scroll').evaluateAll((els) => els.map((e) => getComputedStyle(e).overflowX));
    expect(regions.length).toBeGreaterThan(0);
    expect(regions.every((o) => o === 'auto')).toBe(true);
  } finally {
    await context.close();
  }
});
