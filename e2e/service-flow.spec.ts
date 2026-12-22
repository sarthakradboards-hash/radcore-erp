// The Service flow on the jobs board and the job's form (RAD-225; BRD AC-05): a new job takes its customer and its unit from
// Masters pickers (the customer made on the spot), shows on the board in its stage, is diagnosed, estimated, approved,
// repaired and then closed under warranty from the form, which links the invoice it makes. The model, its type and the
// estimate's GST rate are seeded through the API, new each run; the service charge is the one the migrations seed.
import { randomUUID } from 'node:crypto';
import { indiaDate } from '@radcore/lib-common';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson } from './people.ts';
import { openYearFor } from './seed-stock.ts';

const R = randomUUID().slice(0, 6).toUpperCase();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
let api: APIRequestContext;
// Saving the job before its photo and signatures are checked answers 422 not_ready; the save is retried.
test.use({ expectedStatuses: [404, 409, 422] });

async function send<T>(method: 'post' | 'put', url: string, data: unknown): Promise<T> {
  const r = await api[method](`/api${url}`, { headers: { 'idempotency-key': randomUUID() }, data });
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()) as T;
}

test.beforeAll(async ({ baseURL }) => {
  api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Service ${R}` })).email);
  await openYearFor(indiaDate(new Date()));
  // Billing a job takes its service bay from the settings.
  const { id: bay } = await send<{ id: string }>('post', '/stock/locations', { code: `SB${R}`, name: `E2E service bay ${R}`, kind: 'service_bay', partyId: null });
  await send('put', '/settings/service.bay', { value: bay, reason: 'E2E' });
  const { id: categoryId } = await send<{ id: string }>('post', '/item-categories', { name: `E2E service flow ${R}` });
  await send('put', '/gst/rates', { hsn: '998719', effectiveFrom: '2025-04-01', rate: '18', source: 'E2E', note: null, reason: 'E2E' });
  const { id: itemId } = await send<{ id: string }>('post', '/items', { sku: `E2E-${R}-S1`, name: `E2E scooter ${R}`, categoryId, hsn: '8711', unit: 'NOS',
    barcode: null, serialised: false, hasChassis: false, purchasePrice: null });
  const { id: typeId } = await send<{ id: string }>('post', '/service/product-types', { name: `E2E scooter type ${R}` });
  await send('put', `/service/models/${itemId}`, { productTypeId: typeId, warrantyMonths: 12 });
});
test.afterAll(async () => { await api?.dispose(); });
test.beforeEach(async ({ page }) => { await page.context().addCookies((await api.storageState()).cookies); });

async function sign(page: Page, who: string) {
  const group = page.getByRole('group', { name: who });
  const pad = group.getByRole('img', { name: who });
  // Drawn again if it wasn't taken: "Signature accepted." shows only once the upload is confirmed.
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

test('AC-05: a job from a new customer, through the board, to its invoice', async ({ page }) => {
  // The board and its list: every stage a column, the keyboard reaches New job, and nothing runs off a phone's width.
  await page.goto('/workshop/jobs/board');
  await expect(page.getByRole('heading', { level: 1, name: 'Jobs board' })).toBeVisible();
  for (const stage of ['Diagnosis', 'Estimate', 'Repair', 'Ready']) await expect(page.getByRole('heading', { level: 2, name: stage })).toBeVisible();
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expectAccessible(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('link', { name: 'New job' }).focus();
  await page.keyboard.press('Enter');

  // The customer is made in Masters from the box; the unit is searched there, and the box offers to make one too.
  await expect(page.getByRole('heading', { level: 1, name: 'New job' })).toBeVisible();
  const customer = page.getByRole('combobox', { name: 'Customer' });
  await customer.fill(`Meera ${R}`);
  await page.getByRole('option', { name: `Create “Meera ${R}”` }).click();
  await expect(customer).toHaveValue(`Meera ${R}`);
  const unit = page.getByRole('combobox', { name: 'Unit (model)' });
  await unit.fill(`E2E scooter ${R}`);
  await expect(page.getByRole('option', { name: 'Create and edit…' })).toBeVisible();
  await page.getByRole('option', { name: new RegExp(`E2E scooter ${R}`) }).click();
  // The warranty is worked out as the serial is typed; a choice made before the answer would be set back by it.
  const worked = page.waitForResponse(/\/jobs\/device/);
  await page.getByLabel('Serial number').fill(`SN-${R}`);
  await worked;
  await expect(page.getByLabel('Non-warranty')).toBeChecked();
  await page.getByLabel('What is wrong with it').fill('Does not start');
  // The serial isn't one of our sales, so this warranty is the desk's own call, with its reason.
  await page.getByLabel('Under warranty').check();
  await page.getByLabel('Why this warranty').fill('E2E goodwill');
  await page.getByLabel('Add a photo').setInputFiles({ name: 'device.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText('1 of 3 added')).toBeVisible();
  await sign(page, 'Customer’s signature');
  await sign(page, 'Receiver’s signature');
  // The photo and signatures are checked in the background: saving waits for them.
  await expect(async () => {
    await page.getByRole('button', { name: 'Save and number the job' }).click();
    await expect(page.getByRole('heading', { level: 1, name: /^Job S\d{3,}$/ })).toBeVisible({ timeout: 4000 });
  }).toPass({ timeout: 60_000 });
  const heading = await page.getByRole('heading', { level: 1, name: /^Job S\d{3,}$/ }).innerText();
  const number = /S\d{3,}/.exec(heading)?.[0] ?? '';
  const jobUrl = page.url();

  // The job is on the board in Diagnosis, and its card opens by keyboard.
  await page.goto('/workshop/jobs/board');
  const card = page.getByRole('region', { name: 'Diagnosis' }).getByRole('listitem').filter({ hasText: number });
  await expect(card).toContainText(`Meera ${R}`);
  await card.getByRole('link', { name: number }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  await expectAccessible(page);

  // Diagnosed, then priced with the service charge as a line, sent and approved by phone.
  await page.getByRole('tab', { name: 'Diagnosis' }).click();
  await page.getByRole('textbox', { name: 'Diagnosis', exact: true }).fill('Controller burnt');
  await page.getByRole('button', { name: 'Submit diagnosis' }).click();
  await expect(page.getByText(/Diagnosed on/)).toBeVisible();
  await page.getByRole('tab', { name: 'Estimate' }).click();
  await page.getByLabel('Add a service').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Add service line' }).click();
  // Under warranty every line costs nothing.
  await expect(page.getByLabel(/^Rate of /)).toHaveValue('0');
  await expect(page.getByText(/Untaxed/)).toContainText('0.00');
  await page.getByRole('button', { name: 'Send estimate' }).click();
  await expect(page.getByText('Version 1 sent: waiting for the customer.')).toBeVisible();
  await page.getByRole('button', { name: 'Record answer' }).click();
  await expect(page.getByText('Repair', { exact: true }).first()).toBeVisible();

  // Repair done from the header; the job is Ready, and the header offers Close under warranty (Create invoice on a paid job).
  await page.getByRole('button', { name: 'Repair done' }).click();
  await expect(page.getByText('Repair done: ready for pickup.').first()).toBeVisible();
  await page.getByRole('button', { name: 'Close under warranty' }).click();
  const dialog = page.getByRole('dialog', { name: 'Close under warranty' });
  await expect(dialog.getByText(/0\.00 before GST/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Close under warranty' }).click();
  await expect(page.getByText(/Job closed under warranty: invoice .* at nothing to pay/).first()).toBeVisible();
  const invoice = page.getByRole('link', { name: /^Invoice / });
  await expect(page.getByRole('button', { name: 'Close under warranty' })).toBeHidden();
  await invoice.click();
  await expect(page).toHaveURL(/\/sales\/invoices\/[0-9a-f-]+$/);

  // A handed-back job leaves the board; its page still opens.
  await page.goto('/workshop/jobs/board');
  await expect(page.getByRole('link', { name: number })).toHaveCount(0);
  await page.goto(jobUrl);
  await expect(page.getByRole('list', { name: 'Job stage' }).locator('[aria-current="step"]')).toContainText('Handed back');
});
