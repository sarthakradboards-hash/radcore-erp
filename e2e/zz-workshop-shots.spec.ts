// SCRATCH, never merged: pictures of the workshop screens for RAD-277, with made-up data.
import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { apiSignIn, seedPerson } from './people.ts';

const R = randomUUID().slice(0, 6).toUpperCase();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
let api: APIRequestContext;
// Saving the job before its photo and signatures are checked answers 422 not_ready; the save is retried.
// 409: the customer answers a version the desk has since revised.
test.use({ expectedStatuses: [404, 409, 422] });
test.describe.configure({ timeout: 600_000 });

async function send<T>(method: 'post' | 'put', url: string, data: unknown): Promise<T> {
  const r = await api[method](`/api${url}`, { headers: { 'idempotency-key': randomUUID() }, data });
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()) as T;
}

test.beforeAll(async ({ baseURL }) => {
  api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Diagnosis ${R}` })).email);
  const { id: categoryId } = await send<{ id: string }>('post', '/item-categories', { name: `E2E diagnosis ${R}` });
  // An HSN of this run's own, at 18%, so the amount to pay on the tracking page is known.
  const hsn = `8714${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
  await send('put', '/gst/rates', { hsn, effectiveFrom: '2025-04-01', rate: '18', source: 'E2E', note: null, reason: 'E2E' });
  const item = async (sku: string, name: string) => (await send<{ id: string }>('post', '/items', { sku: `E2E-${R}-${sku}`, name: `${name} ${R}`, categoryId,
    hsn, unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: null })).id;
  const { id: typeId } = await send<{ id: string }>('post', '/service/product-types', { name: `E2E diag type ${R}` });
  await send('put', `/service/product-types/${typeId}/checklist`, { items: ['Battery', 'Motor'] });
  const model = await item('M1', 'E2E model');
  const other = await item('M2', 'E2E other model');
  await send('put', `/service/models/${model}`, { productTypeId: typeId, warrantyMonths: 12 });
  await send('put', `/service/models/${other}`, { productTypeId: typeId, warrantyMonths: 12 });
  const part = async (sku: string, name: string, fits: string[]) => send('put', `/service/parts/${await item(sku, name)}`,
    { productTypeId: typeId, warrantyMonths: 6, active: true, fits });
  await part('P1', 'E2E fitting part', [model]);
  await part('P2', 'E2E other part', [other]);
});
test.afterAll(async () => { await api?.dispose(); });
test.beforeEach(async ({ page }) => { await page.context().addCookies((await api.storageState()).cookies); });

/** Takes a device of the model in at the desk (a new customer each time) and opens its job card. */
async function takeIn(page: Page, issue: string): Promise<string> {
  await page.goto('/workshop/intake');
  await page.getByLabel('Mobile number').fill(`9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`);
  await page.getByRole('button', { name: 'Find customer' }).click();
  await page.getByLabel('Name', { exact: true }).fill(`Ravi ${R}`);
  await page.getByLabel('Model', { exact: true }).selectOption({ label: `E2E model ${R}` });
  await page.getByLabel('Serial number').fill(`SN-${randomUUID().slice(0, 6)}`);
  await page.getByLabel('What is wrong with it').fill(issue);
  await page.getByLabel('Add a photo').setInputFiles({ name: 'device.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText('1 of 3 added')).toBeVisible();
  for (const who of ['Customer’s signature', 'Receiver’s signature']) {
    const group = page.getByRole('group', { name: who });
    const pad = group.getByRole('img', { name: who });
    // Drawn again if it wasn't taken: a stroke that misses a pad which has just moved sends nothing (seen in CI).
    // "Signature accepted." shows only once the upload is confirmed.
    await expect(async () => {
      await pad.scrollIntoViewIfNeeded();
      const box = (await pad.boundingBox())!;
      await page.mouse.move(box.x + 20, box.y + 40);
      await page.mouse.down();
      await page.mouse.move(box.x + 160, box.y + 120, { steps: 6 });
      await page.mouse.up();
      await group.getByRole('button', { name: 'Accept signature' }).click();
      await expect(group.getByText('Signature accepted.')).toBeVisible({ timeout: 5000 });
    }).toPass();
  }
  await expect(async () => {
    await page.getByRole('button', { name: 'Save and number the job' }).click();
    await expect(page.locator('#main').getByRole('status').filter({ hasText: /Taken in as S\d{3,}/ })).toBeVisible({ timeout: 4000 });
  }).toPass({ timeout: 60_000 });
  const number = /S\d{3,}/.exec(await page.locator('#main').getByRole('status').filter({ hasText: /Taken in as S\d{3,}/ }).innerText())?.[0] ?? '';
  await page.goto('/workshop/jobs');
  await page.getByRole('row').filter({ hasText: number }).getByRole('link', { name: number }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Job ${number}` })).toBeVisible();
  return number;
}

async function shoot(page: Page, name: string) {
  await page.waitForTimeout(800);
  for (const width of [1366, 360, 320]) {
    await page.setViewportSize({ width, height: width > 700 ? 768 : 700 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((s) => {
        document.documentElement.dataset['theme'] = s;
        document.documentElement.style.setProperty('--font-sans', '"Liberation Sans"'); // GitHub's machine has no bold system font
      }, theme);
      if (width < 700) expect.soft(await page.evaluate(() => [...document.querySelectorAll('.kit-table-main .kit-table-scroll')].every((x) => x.scrollWidth <= x.clientWidth)), `${name} table cut at ${String(width)}`).toBe(true);
      await page.screenshot({ path: `shots/${name}-${String(width)}-${theme}.png`, fullPage: true });
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), `${name} at ${String(width)}`).toBeLessThanOrEqual(width);
    }
  }
  await page.setViewportSize({ width: 1366, height: 768 });
}

test('pictures: the workshop', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await takeIn(page, 'Charger port is loose');
  await takeIn(page, 'Brakes make a noise');
  await takeIn(page, 'Wobbles at speed');
  await shoot(page, 'job');
  await page.getByRole('tab', { name: 'Parts' }).click();
  await page.getByLabel(`Quantity of E2E fitting part ${R}`).fill('2');
  await page.getByLabel(`Quantity of E2E fitting part ${R}`).press('Enter');
  await expect(page.getByRole('heading', { name: 'Parts picked' })).toBeVisible();
  await page.getByRole('tab', { name: 'Diagnosis' }).click();
  await page.getByRole('textbox', { name: 'Diagnosis', exact: true }).fill('Motor worn; needs the fitting part');
  await page.getByRole('button', { name: 'Submit diagnosis' }).click();
  await expect(page.getByText(/Diagnosed on/)).toBeVisible();
  await page.getByRole('tab', { name: 'Estimate' }).click();
  await shoot(page, 'job-estimate');
  for (const [name, url] of [['jobs', '/workshop/jobs'], ['board', '/workshop/jobs/board'], ['intake', '/workshop/intake'], ['job-new', '/workshop/jobs/new'],
    ['register', '/workshop/register'], ['claims', '/workshop/claims'], ['dashboard', '/workshop/dashboard']] as const) {
    await page.goto(url);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await shoot(page, name);
  }
});
