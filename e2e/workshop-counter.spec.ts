// RAD-181 (ADR-011 §2–§7, M6-W2): customers fill in the counter form from the poster (here through the public door, as
// the page's Turnstile script can't load in CI); the desk lists them at "At the counter", receives one (numbered, into
// diagnosis) and discards another (deleted). The customer's own page is checked as far as it renders without a site key.
import { randomBytes, randomUUID } from 'node:crypto';
import { request, type APIRequestContext } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson } from './people.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const R = randomUUID().slice(0, 6).toUpperCase();
const phone = () => `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;
let api: APIRequestContext;
let itemId = '';

async function send<T>(method: 'post' | 'put', url: string, data: unknown): Promise<T> {
  const r = await api[method](`/api${url}`, { headers: { 'idempotency-key': randomUUID() }, data });
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()) as T;
}

/** A form as a customer's phone sends it: no sign-in, a captcha token (the e2e API's Turnstile always passes). */
async function customerSends(baseURL: string, name: string, issue: string, withPhoto = false): Promise<string> {
  const door = await request.newContext({ baseURL });
  const r = await door.post('/api/public/counter-forms', { headers: { 'idempotency-key': randomUUID(), origin: baseURL }, data: { name, phone: phone(), email: null, city: 'Pune',
    pincode: '411001', itemId, modelText: null, productTypeId: null, serialNo: null, colour: 'Black', issue, captcha: 'e2e-token' } });
  expect(r.status(), await r.text()).toBe(200);
  const { reference, token } = (await r.json()) as { reference: string; token: string };
  if (withPhoto) {
    // The customer's photo, as the page sends it: start, post to the bucket, confirm (which queues its staged check).
    const headers = { 'idempotency-key': randomUUID(), origin: baseURL };
    const up = (await (await door.post('/api/l/counter-form/photo', { headers, data: { token, filename: 'p.png', contentType: 'image/png' } })).json()) as
      { url: string; fields: Record<string, string> };
    const form = new FormData();
    for (const [k, v] of Object.entries(up.fields)) form.append(k, v);
    form.append('file', new Blob([PNG], { type: 'image/png' }), 'p.png');
    expect((await fetch(up.url, { method: 'POST', body: form })).ok).toBe(true);
    const confirmed = await door.post('/api/l/counter-form/confirm', { headers: { ...headers, 'idempotency-key': randomUUID() }, data: { token } });
    expect(confirmed.status(), await confirmed.text()).toBe(200);
  }
  await door.dispose();
  return reference;
}

test.beforeAll(async ({ baseURL }) => {
  api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Counter ${R}` })).email);
  const { id: categoryId } = await send<{ id: string }>('post', '/item-categories', { name: `E2E counter ${R}` });
  ({ id: itemId } = await send<{ id: string }>('post', '/items', { sku: `E2E-${R}-C1`, name: `E2E scooter ${R}`, categoryId, hsn: '8714', unit: 'NOS',
    barcode: null, serialised: false, hasChassis: false, purchasePrice: null }));
  const { id: typeId } = await send<{ id: string }>('post', '/service/product-types', { name: `E2E scooter type ${R}` });
  await send('put', `/service/models/${itemId}`, { productTypeId: typeId, warrantyMonths: 12 });
});
// Receiving before the signatures are checked is refused (not_ready): the journey saves again.
test.use({ expectedStatuses: [422] });
test.afterAll(async () => { await api?.dispose(); });

test('the customer’s page renders for anyone', async ({ page }) => {
  await page.goto('/counter');
  await expect(page.getByRole('heading', { level: 1, name: 'Tell us about your device' })).toBeVisible();
  await expectAccessible(page);
});

test('the desk receives one counter form and discards another', async ({ page, baseURL }) => {
  const received = await customerSends(baseURL!, `Meera ${R}`, 'Battery drains fast', true);
  const discarded = await customerSends(baseURL!, `Ravi ${R}`, 'Never handed over');
  await page.context().addCookies((await api.storageState()).cookies);

  await page.goto('/workshop/counter');
  await expect(page.getByRole('heading', { level: 1, name: 'At the counter' })).toBeVisible();
  await expectAccessible(page);
  await expect(page.getByRole('row').filter({ hasText: received })).toContainText(`Meera ${R}`);
  await expect(page.getByRole('row').filter({ hasText: received })).toContainText('1 photo,');

  // Never handed over: the form is deleted.
  await page.getByRole('row').filter({ hasText: discarded }).getByRole('button', { name: 'Never handed over: discard' }).click();
  await page.getByRole('dialog', { name: `Discard form ${discarded}?` }).getByRole('button', { name: 'Discard the form' }).click();
  await expect(page.getByRole('row').filter({ hasText: discarded })).toHaveCount(0);

  // Receive device: the desk's form opens filled in; the signatures are the desk's to take.
  await page.getByRole('row').filter({ hasText: received }).getByRole('link', { name: 'Receive device' }).click();
  await expect(page.getByText(`Receiving the counter form ${received}`)).toBeVisible();
  await expect(page.getByLabel('What is wrong with it')).toHaveValue('Battery drains fast');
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
  await expect(async () => {
    await page.getByRole('button', { name: 'Save and number the job' }).click();
    await expect(page.locator('#main').getByText(/Taken in as S\d{3,}/)).toBeVisible({ timeout: 4000 });
  }).toPass({ timeout: 60_000 });
  const number = /S\d{3,}/.exec(await page.locator('#main').getByText(/Taken in as S\d{3,}/).innerText())?.[0] ?? '';

  // The form is gone from the counter, and the job is in the queue at diagnosis.
  await page.goto('/workshop/counter');
  await expect(page.getByRole('row').filter({ hasText: received })).toHaveCount(0);
  await page.goto('/workshop/jobs');
  await expect(page.getByRole('row').filter({ hasText: number })).toContainText('Diagnosis');
});
