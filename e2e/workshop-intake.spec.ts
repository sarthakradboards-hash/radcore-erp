// RAD-180 (ADR-011, M6-W1): the desk takes a device in, with its photo and both signatures, and finds it in the job queue.
// The model and its product type are seeded through the API (W11's setup routes), new each run; the customer is new too.
import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson } from './people.ts';

const R = randomUUID().slice(0, 6).toUpperCase();
const PHONE = `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
let api: APIRequestContext;

async function send<T>(method: 'post' | 'put', url: string, data: unknown): Promise<T> {
  const r = await api[method](`/api${url}`, { headers: { 'idempotency-key': randomUUID() }, data });
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()) as T;
}

test.beforeAll(async ({ baseURL }) => {
  api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Desk ${R}` })).email);
  const { id: categoryId } = await send<{ id: string }>('post', '/item-categories', { name: `E2E desk ${R}` });
  const { id: itemId } = await send<{ id: string }>('post', '/items', { sku: `E2E-${R}-U1`, name: `E2E unicycle ${R}`, categoryId, hsn: '8714', unit: 'NOS',
    barcode: null, serialised: false, hasChassis: false, purchasePrice: null });
  const { id: typeId } = await send<{ id: string }>('post', '/service/product-types', { name: `E2E wheel ${R}` });
  await send('put', `/service/models/${itemId}`, { productTypeId: typeId, warrantyMonths: 12 });
});
// Saving before the photo and signatures are checked is refused (not_ready): the journey saves again.
test.use({ expectedStatuses: [422] });
test.afterAll(async () => { await api?.dispose(); });
test.beforeEach(async ({ page }) => { await page.context().addCookies((await api.storageState()).cookies); });

test('a slow serial lookup answering after a newer one is ignored', async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  // The first lookup is held back, then answers "sold by us"; the second goes to the server, which says it is not.
  await page.route('**/api/jobs/device?*SLOW*', async (route) => {
    await held;
    await route.fulfill({ json: { unitId: null, itemId: null, model: null, soldOn: '2020-01-01', warrantyMonths: null, warranty: 'warranty' } });
  });
  await page.goto('/workshop/intake');
  const slow = page.waitForRequest(/SLOW/);
  await page.getByLabel('Serial number').fill(`SLOW-${R}`);
  await slow;
  await page.getByLabel('Serial number').fill(`FAST-${R}`);
  await expect(page.getByText(/Not one of our sales/)).toBeVisible();
  const late = page.waitForResponse(/SLOW/);
  release();
  await (await late).finished();
  // Two frames for the page to have taken the late answer, were it going to.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.getByText(/Not one of our sales/)).toBeVisible();
  await expect(page.getByText(/01-01-2020|2020-01-01/)).toHaveCount(0);
});

test('the desk takes a device in and finds it in the queue', async ({ page }) => {
  await page.goto('/workshop/intake');
  await expect(page.getByRole('heading', { level: 1, name: 'Take in a device' })).toBeVisible();
  await expectAccessible(page);
  // Saving an empty form words each missing answer in its place, never the kit's "report it" fault.
  await page.getByRole('button', { name: 'Save and number the job' }).click();
  await expect(page.getByRole('group', { name: 'Customer’s signature' }).getByText('Both signatures are needed.')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Receiver’s signature' }).getByText('Both signatures are needed.')).toBeVisible();
  await expect(page.getByText('Enter the customer’s name')).toBeVisible();
  await expect(page.getByText(/Please report it/)).toHaveCount(0);
  // A file that isn't a picture is refused on the box, with its own words.
  await page.getByLabel('Add a photo').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a picture') });
  await expect(page.getByText('That file isn’t a picture we take.')).toBeVisible();
  // Enter in the phone box finds the customer; it doesn't save the form.
  await page.getByLabel('Mobile number').fill(PHONE);
  await page.getByLabel('Mobile number').press('Enter');
  await expect(page.getByText('No customer has this number yet')).toBeVisible();
  await page.getByLabel('Name', { exact: true }).fill(`Asha ${R}`);
  await page.getByLabel('PIN code').fill('411001');
  await page.getByLabel('City').fill('Pune');
  await page.getByLabel('Model', { exact: true }).selectOption({ label: `E2E unicycle ${R}` });
  await page.getByLabel('Serial number').fill(`SN-${R}`);
  // The warranty is worked out as the serial is given; the button asks again.
  await expect(page.getByText(/Not one of our sales/)).toBeVisible();
  await page.getByRole('button', { name: 'Check serial' }).click();
  await expect(page.getByText(/Not one of our sales/)).toBeVisible();
  await page.getByLabel('Colour').fill('Black');
  await page.getByLabel('What is wrong with it').fill('Does not power on');
  await page.getByRole('group', { name: 'Left with the device' }).getByLabel('Charger').check();
  await page.getByLabel('Add a photo').setInputFiles({ name: 'device.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText('1 of 3 added')).toBeVisible();
  for (const who of ['Customer’s signature', 'Receiver’s signature']) {
    const group = page.getByRole('group', { name: who });
    const pad = group.getByRole('img', { name: who });
    await pad.scrollIntoViewIfNeeded();
    const box = (await pad.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 160, box.y + 120, { steps: 6 });
    await page.mouse.up();
    await group.getByRole('button', { name: 'Accept signature' }).click();
    await expect(group.getByText('Signature accepted.')).toBeVisible();
  }
  // The save button stays in the page, so it never lies over "Accept signature".
  await expect(page.locator('.kit-form-foot')).toHaveCSS('position', 'static');
  // The photo and signatures are checked in the background: saving waits for them.
  await expect(async () => {
    await page.getByRole('button', { name: 'Save and number the job' }).click();
    await expect(page.locator('#main').getByText(/Taken in as S\d{3,}/)).toBeVisible({ timeout: 4000 });
  }).toPass({ timeout: 60_000 });
  const number = /S\d{3,}/.exec(await page.locator('#main').getByText(/Taken in as S\d{3,}/).innerText())?.[0] ?? '';
  await expect(page.getByRole('button', { name: 'Print the receipt' })).toBeVisible();

  await page.goto('/workshop/jobs');
  await expect(page.getByRole('heading', { level: 1, name: 'Jobs' })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: number });
  await expect(row).toContainText(`Asha ${R}`);
  await expect(row).toContainText(`E2E unicycle ${R}`);
  await expect(row).toContainText('Diagnosis');
  // Its diagnosis clock runs: the bar and its words on the queue, and days open (RAD-186).
  await expect(row).toContainText('On track');
  await expect(row).toContainText('0 days');
  await expectAccessible(page);
  await row.getByRole('link', { name: number }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Job ${number}` })).toBeVisible();
  await expect(page.getByText('Does not power on')).toBeVisible();
  await expect(page.getByText('On track')).toBeVisible();

  // Home counts the overdue jobs and opens the queue on them.
  await page.goto('/');
  const tile = page.getByRole('region', { name: 'Waiting for you' }).getByRole('link', { name: /Overdue jobs/ });
  await expect(tile).toHaveAttribute('href', '/workshop/jobs?show=overdue');
  await tile.click();
  await expect(page.getByRole('button', { name: /^Overdue only/, pressed: true })).toBeVisible();
});
