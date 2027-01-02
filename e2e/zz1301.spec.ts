// RAD-183 (ADR-011, M6-W4): a job is diagnosed: its checklist ticked, parts picked from the catalog (those fitting the
// model first, all one click away, no price shown), and the diagnosis submitted; and a job that can't be fixed goes to
// ready as unrepaired. The catalog (type, checklist, model, parts) is seeded through W11's setup routes, new each run; the
// jobs are taken in through the desk screen, as W1's spec does.
import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { faults } from './o3.ts';
import { apiSignIn, seedPerson } from './people.ts';

const R = randomUUID().slice(0, 6).toUpperCase();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
let api: APIRequestContext;
// Saving the job before its photo and signatures are checked answers 422 not_ready; the save is retried.
// 409: the customer answers a version the desk has since revised.
test.use({ expectedStatuses: [404, 409, 422] });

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


// RAD-184 (M6-W5): the service head prices a diagnosed job, sends the estimate, revises it, and records the customer's answer.
/** Takes a job in, picks a part and submits the diagnosis, so it waits in quote; opens its Estimate tab. */
async function toEstimate(page: Page, issue: string) {
  await takeIn(page, issue);
  await page.getByRole('tab', { name: 'Parts' }).click();
  await page.getByLabel(`Quantity of E2E fitting part ${R}`).fill('2');
  await page.getByLabel(`Quantity of E2E fitting part ${R}`).press('Enter');
  await expect(page.getByRole('heading', { name: 'Parts picked' }).locator('xpath=following-sibling::ul[1]')).toContainText('× 2');
  await page.getByRole('tab', { name: 'Diagnosis' }).click();
  await page.getByRole('textbox', { name: 'Diagnosis', exact: true }).fill('Motor worn');
  await page.getByRole('button', { name: 'Submit diagnosis' }).click();
  await expect(page.getByText(/Diagnosed on/)).toBeVisible();
  await page.getByRole('tab', { name: 'Estimate' }).click();
}

const say = (what: string, v: unknown) => console.log(`OC2 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
test('rates with commas on an estimate: typed, saved, sent, the right total', async ({ page }) => {
  test.setTimeout(150_000); await toEstimate(page, 'Rates with commas'); const part = page.getByLabel(`Rate of E2E fitting part ${R}`), charge = page.getByLabel('Rate of Service charge'), totals = async () => (await page.getByText(/^Total/).allInnerTexts()), refused = page.getByText('Enter a price in rupees');
  await part.fill('1,500'); await expect(page.getByText('₹3,000.00').first()).toBeVisible();
  await page.getByLabel('Add a service').selectOption({ label: 'Service charge' }); await page.getByRole('button', { name: 'Add service line' }).click(); await charge.fill('1,50,000.50'); await expect(page.getByText('₹1,50,000.50').first()).toBeVisible(); say('before saving', await totals());
  await page.getByRole('button', { name: 'Save prices' }).click(); await expect(page.getByText('Prices saved.').first()).toBeAttached(); await expect(refused).toHaveCount(0); say('saved', await totals()); await page.reload(); await page.getByRole('tab', { name: 'Estimate' }).click(); await expect(part).toBeVisible(); say('after a reload', { part: await part.inputValue(), charge: await charge.inputValue(), totals: await totals() }); expect(Number(await part.inputValue())).toBe(1500); expect(Number(await charge.inputValue())).toBe(150000.5); await expect(page.getByText('₹1,53,000.50').first()).toBeVisible();
  for (const bad of ['1,50', '15,00', '1,,500', 'abc']) { await part.fill(bad); await page.getByRole('button', { name: 'Save prices' }).click(); await expect(part, bad).toHaveAttribute('aria-invalid', 'true'); await expect(refused).toBeVisible(); await expect(part).toBeFocused(); }
  for (const good of ['₹ 1,500', '150,000', '1,500']) { await part.fill(good); await page.getByRole('button', { name: 'Save prices' }).click(); await expect(refused, good).toHaveCount(0); await expect(part).toHaveAttribute('aria-invalid', 'false'); await page.waitForLoadState('networkidle'); say(`typed ${good}`, { box: await part.inputValue(), totals: await totals() }); }
  await page.setViewportSize({ width: 360, height: 760 }); const f = await faults(page); say('at 360', f); expect.soft(f.filter((x) => /sideways|past the screen|over each other/.test(x))).toEqual([]);
  await page.getByRole('button', { name: 'Send estimate' }).click(); await expect(page.getByText('Version 1 sent: waiting for the customer.')).toBeVisible(); say('sent', await totals()); await expect(page.getByText('Total ₹1,53,000.50')).toBeVisible();
});
