// The Service flow on the jobs board and the job's form (RAD-225; BRD AC-05: "Open a job card for a unit received for repair,
// add a part, close the job and bill it"): a new job takes its customer and its unit from Masters pickers (the customer made
// on the spot), shows on the board, is diagnosed with a part, estimated with the part and the service charge, approved, the
// part fitted from stock, repaired, and billed from the form with a cash payment of the GST total; a second, shorter journey
// closes a job under warranty. The model, the part, its stock, the customer's price list and the service bay are seeded through
// the API, new each run; the service charge is the one the migrations seed.
import { randomBytes, randomUUID } from 'node:crypto';
import { indiaDate } from '@radcore/lib-common';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { inMore, notOffered } from './more.ts';
import { apiSignIn, seedPerson, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

const R = randomUUID().slice(0, 6).toUpperCase();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
let api: APIRequestContext;
let partId = '';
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
  // A part that fits it, in stock in the parts store the settings name.
  // An HSN of this run's own, at 18%.
  const hsn = `8714${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
  await send('put', '/gst/rates', { hsn, effectiveFrom: '2025-04-01', rate: '18', source: 'E2E', note: null, reason: 'E2E' });
  partId = (await send<{ id: string }>('post', '/items', { sku: `E2E-${R}-P1`, name: `E2E controller ${R}`, categoryId, hsn, unit: 'NOS', barcode: null,
    serialised: false, hasChassis: false, purchasePrice: null })).id;
  await send('put', `/service/parts/${partId}`, { productTypeId: typeId, warrantyMonths: 6, active: true, fits: [itemId] });
  const { id: store } = await send<{ id: string }>('post', '/stock/locations', { code: `PS${R}`, name: `E2E parts store ${R}`, kind: 'stores', partyId: null });
  await receiveStock([{ itemId: partId, qty: '40', rate: '100.00' }], store, indiaDate(new Date()));
  await send('put', '/settings/service.parts_place', { value: store, reason: 'E2E' });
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

/** Opens the board, goes to New job by keyboard, makes the customer from the box, picks the unit and saves; answers the job's number, heading and address. */
async function newJob(page: Page, customer: string, issue: string, warranty: boolean) {
  await page.goto('/workshop/jobs/board');
  await expect(page.getByRole('heading', { level: 1, name: 'Jobs board' })).toBeVisible();
  for (const stage of ['Diagnosis', 'Estimate', 'Repair', 'Ready']) await expect(page.getByRole('heading', { level: 2, name: stage })).toBeVisible();
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expectAccessible(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('link', { name: 'New job' }).focus();
  await page.keyboard.press('Enter');

  // The customer is made in Masters from the box; the unit box lists only the models the workshop services.
  await expect(page.getByRole('heading', { level: 1, name: 'New job' })).toBeVisible();
  const box = page.getByRole('combobox', { name: 'Customer' });
  await box.fill(customer);
  await page.getByRole('option', { name: `Create “${customer}”` }).click();
  await page.getByRole('button', { name: 'Add customer' }).click();
  await expect(box).toHaveValue(customer);
  const unit = page.getByRole('combobox', { name: 'Unit (model)' });
  await unit.fill(`E2E controller ${R}`);
  // The list's own options: the Product type box beside it has options too.
  await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(0);
  await unit.fill(`E2E scooter ${R}`);
  await page.getByRole('option', { name: new RegExp(`E2E scooter ${R}`) }).click();
  // The warranty is worked out as the serial is typed; a choice made before the answer would be set back by it.
  const worked = page.waitForResponse(/\/jobs\/device/);
  await page.getByLabel('Serial number').fill(`SN-${randomUUID().slice(0, 6)}`);
  await worked;
  await expect(page.getByLabel('Non-warranty')).toBeChecked();
  await page.getByLabel('What is wrong with it').fill(issue);
  if (warranty) {
    // The serial isn't one of our sales, so this warranty is the desk's own call, with its reason.
    await page.getByLabel('Under warranty').check();
    await page.getByLabel('Why this warranty').fill('E2E goodwill');
  }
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
  return { heading, number: /S\d{3,}/.exec(heading)?.[0] ?? '', url: page.url() };
}

/** The board shows the job in Diagnosis, and its card opens by keyboard. */
async function openFromBoard(page: Page, job: { heading: string; number: string }, customer: string) {
  await page.goto('/workshop/jobs/board');
  const card = page.getByRole('region', { name: 'Diagnosis' }).getByRole('listitem').filter({ hasText: job.number });
  await expect(card).toContainText(customer);
  await card.getByRole('link', { name: job.number }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: job.heading })).toBeVisible();
  await expectAccessible(page);
}

async function diagnose(page: Page) {
  await page.getByRole('tab', { name: 'Diagnosis' }).click();
  await page.getByRole('textbox', { name: 'Diagnosis', exact: true }).fill('Controller burnt');
  await page.getByRole('button', { name: 'Submit diagnosis' }).click();
  // The estimate is what comes next, so its tab opens (W6); the diagnosis stays on its own.
  await expect(page.getByRole('tab', { name: 'Estimate' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Diagnosis' }).click();
  await expect(page.getByText(/Diagnosed on/)).toBeVisible();
}

/** The estimate's service line, sent and approved by phone: the job goes to Repair. */
async function approve(page: Page, rate: string | null) {
  await page.getByRole('tab', { name: 'Estimate' }).click();
  await page.getByLabel('Add a service').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Add service line' }).click();
  // The service line is the last one; the part above it already has its list rate.
  if (rate !== null) await page.getByLabel(/^Rate of /).last().fill(rate);
  await page.getByRole('button', { name: 'Send estimate' }).click();
  await expect(page.getByText('Version 1 sent: waiting for the customer.')).toBeVisible();
  const answered = page.waitForResponse((r) => r.url().endsWith('/estimate/answer') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Record answer' }).click();
  await answered;
  await expect(page.getByText('Repair', { exact: true }).first()).toBeVisible();
}

/** A price list of the customer's own with a rate for the part and the service charge, approved by the owner (as the sales flow does). */
async function priceList(browser: Browser, baseURL: string, customer: string, jobUrl: string) {
  const q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
  const party = ((await (await api.post('/api/parties/find', { data: { filter: { search: customer }, limit: 10 }, headers: { origin: new URL(baseURL).origin } })).json()) as { items: { id: string }[] }).items[0]!;
  const jobId = jobUrl.split('/').pop()!;
  const charge = ((await (await api.get(`/api/jobs/${jobId}/estimate?input=${q({ id: jobId })}`)).json()) as { charges: { itemId: string }[] }).charges[0]!;
  const list = await send<{ id: string; draftId: string }>('post', '/price-lists', { name: `E2E service list ${randomUUID().slice(0, 6)}`, taxInclusive: false });
  await send('put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId: partId, rate: '200' }, { itemId: charge.itemId, rate: '300' }] });
  await send('post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL });
  try {
    const o = owner.request;
    const send2 = async (method: 'post' | 'put', path: string, data: unknown) => {
      const res = await o[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL).origin } });
      expect(res.status(), await res.text()).toBe(200);
    };
    const pending = (await (await o.get(`/api/approvals/price-list?input=${q({ filter: {}, limit: 100 })}`)).json()) as { items: { id: string; recordId: string }[] };
    const request = pending.items.find((p) => p.recordId === list.draftId)!.id;
    const { versionHash } = (await (await o.get(`/api/approvals/price-list/${request}?input=${q({ id: request })}`)).json()) as { versionHash: string };
    await send2('post', `/approvals/price-list/${request}/decision`, { id: request, decision: 'approve', versionHash });
  } finally {
    await owner.close();
  }
  await send('put', `/sales/party-price-lists/${party.id}`, { partyId: party.id, priceListId: list.id, reason: 'E2E: price list' });
}

/** A paid job taken in, diagnosed with one part, estimated, approved, the part fitted and Repair done: the Create invoice button is next. */
async function readyToBill(page: Page, browser: Browser, baseURL: string, customer: string, issue: string, done = true) {
  const job = await newJob(page, customer, issue, false);
  // The customer's own price list, so the bill has rates to check the estimate against.
  await priceList(browser, baseURL, customer, job.url);
  await openFromBoard(page, job, customer);

  // The part is picked at diagnosis; the estimate starts from it at the list rate, and the service charge is added.
  await page.getByRole('tab', { name: 'Parts' }).click();
  await page.getByLabel(`Quantity of E2E controller ${R}`).fill('1');
  await page.getByLabel(`Quantity of E2E controller ${R}`).press('Enter');
  await expect(page.getByRole('heading', { name: 'Parts picked' }).locator('xpath=following-sibling::ul[1]')).toContainText('× 1');
  await diagnose(page);
  await approve(page, '300');
  // The estimate says what the invoice will ask, GST and all (W3): the Create invoice window's amount below.
  await expect(page.getByText('Total with GST ₹590.00')).toBeVisible();

  // The part is fitted from stock, then Repair done from the header.
  // Not before: Repair done waits for the part the estimate bills.
  await expect(page.getByText(`Fit these parts first: E2E controller ${R}.`)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Repair done' })).toBeDisabled();
  await page.getByRole('tab', { name: 'Parts' }).click();
  await page.getByRole('button', { name: `Fit E2E controller ${R}` }).click();
  await expect(page.getByText('Fitted and issued from stock.').first()).toBeVisible();
  if (!done) return job;
  await page.getByRole('button', { name: 'Repair done' }).click();
  await expect(page.getByText('Repair done: ready for pickup.').first()).toBeVisible();
  return job;
}

test('AC-05: a part is added, the job is closed and billed in cash', async ({ page, browser, baseURL }) => {
  const customer = `Meera ${R}`;
  const job = await readyToBill(page, browser, baseURL!, customer, 'Does not start');

  // Create invoice: the dialog shows the GST total and prefills it; paid in cash in full. (200 + 300) + 18% = 590.00.
  await page.getByRole('button', { name: 'Create invoice' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create invoice' });
  await expect(dialog.getByText(/590\.00, GST included/)).toBeVisible();
  await expect(dialog.getByLabel('Amount')).toHaveValue('590.00');
  await dialog.getByRole('button', { name: 'Create invoice' }).click();
  await expect(page.getByText(/Invoice .* made and the job handed back/).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create invoice' })).toBeHidden();
  await page.getByRole('link', { name: /^Invoice / }).click();
  await expect(page).toHaveURL(/\/sales\/invoices\/[0-9a-f-]+$/);
  await expect(page.getByText('590.00').first()).toBeVisible();

  // A handed-back job leaves the board; its page still opens.
  await page.goto('/workshop/jobs/board');
  await expect(page.getByRole('link', { name: job.number })).toHaveCount(0);
  await page.goto(job.url);
  await expect(page.getByRole('list', { name: 'Job stage' }).locator('[aria-current="step"]')).toContainText('Handed back');
  // Finished: no empty Deadline stands beside the turnaround.
  await expect(page.getByRole('term').filter({ hasText: 'Deadline' })).toHaveCount(0);
});

test('a job in repair goes back to its estimate and is approved again', async ({ page, browser, baseURL }) => {
  await readyToBill(page, browser, baseURL!, `Again ${R}`, 'Estimate changes', false);
  await inMore(page, 'Change the estimate');
  const ask = page.getByRole('dialog', { name: 'Change the estimate' });
  await ask.getByLabel('Reason').fill('A dearer service is needed');
  await ask.getByRole('button', { name: 'Back to estimate' }).click();
  await expect(page.getByText('Back at the estimate.').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Estimate' }).click();
  await page.getByLabel(/^Rate of /).last().fill('400');
  await page.getByRole('button', { name: 'Send estimate' }).click();
  await expect(page.getByText('Version 2 sent: waiting for the customer.')).toBeVisible();
  const answered = page.waitForResponse((r) => r.url().endsWith('/estimate/answer') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Record answer' }).click();
  await answered;
  await expect(page.getByRole('list', { name: 'Job stage' }).locator('[aria-current="step"]')).toContainText('Repair');
});

// RAD-264: the page already holds the estimate the Estimate tab read, from before the job was ready, so the dialog asks
// again and opens on that answer: not on what it held, whether that was no total (slow answer) or an old one.
const ESTIMATE = /\/api\/jobs\/[^/]+\/estimate(\?|$)/;

test('a bill with a line on no price list offers Send for approval at once', async ({ page, browser, baseURL }) => {
  await readyToBill(page, browser, baseURL!, `Unlisted ${R}`, 'No list rate');
  // The server's own answer, with its first line said to be on no price list.
  await page.route(ESTIMATE, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { lines: { noListRate: boolean }[] };
    body.lines[0]!.noListRate = true;
    await route.fulfill({ response, json: body });
  });
  await page.getByRole('button', { name: 'Create invoice' }).click();
  await expect(page.getByRole('dialog', { name: 'Create invoice' }).getByRole('button', { name: 'Send for approval' })).toBeVisible();
});

test('the dialog waits for a slow estimate and opens with the amount', async ({ page, browser, baseURL }) => {
  await page.route(ESTIMATE, async (route) => {
    if (route.request().method() === 'GET') await new Promise((done) => setTimeout(done, 2_000));
    await route.continue();
  });
  await readyToBill(page, browser, baseURL!, `Slow ${R}`, 'Slow estimate');
  await page.getByRole('button', { name: 'Create invoice' }).click();
  await expect(page.getByRole('dialog', { name: 'Create invoice' }).getByLabel('Amount')).toHaveValue('590.00');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test.describe('paying into an account', () => {
  // The refused accounts read is the point of the first half.
  test.use({ expectedStatuses: [403, 404, 409, 422] });
  test('a bill is paid by UPI into an account, and is not offered to someone who can’t see the accounts', async ({ page, browser, baseURL }) => {
    await readyToBill(page, browser, baseURL!, `Upi ${R}`, 'Pays by UPI');
    const dialog = page.getByRole('dialog', { name: 'Create invoice' });
    await page.route(/\/api\/money-accounts(\?|$)/, (route) => route.fulfill({ status: 403, json: { code: 'forbidden', message: 'No', issues: [], requestId: '' } }));
    await page.reload();
    await page.getByRole('button', { name: 'Create invoice' }).click();
    await expect(dialog.getByText('UPI can’t be offered here')).toBeVisible();
    await expect(dialog.getByLabel('Payment now').getByRole('option', { name: 'UPI' })).toHaveCount(0);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.reload();
    await page.getByRole('button', { name: 'Create invoice' }).click();
    await dialog.getByLabel('Payment now').selectOption('upi');
    await dialog.getByLabel('Amount').fill('590.00');
    // A single account is chosen already: cleared, the bill asks for one.
    // Wait for the accounts: one arriving later would be picked again.
    await expect(dialog.getByLabel('Paid into').locator('option')).not.toHaveCount(1);
    await dialog.getByLabel('Paid into').selectOption('');
    await dialog.getByRole('button', { name: 'Create invoice' }).click();
    await expect(dialog.getByText('Choose the account it is paid into')).toBeVisible();
    await dialog.getByLabel('Paid into').selectOption({ index: 1 });
    await dialog.getByRole('button', { name: 'Create invoice' }).click();
    await expect(page.getByText(/Invoice .* made and the job handed back/).first()).toBeVisible();
  });
});

test('a total that changed since the page read it is not the one the dialog opens with', async ({ page, browser, baseURL }) => {
  let old = true;
  await page.route(ESTIMATE, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const body = (await response.json()) as { amountDue: string | null };
    return route.fulfill({ response, json: old && body.amountDue !== null ? { ...body, amountDue: '1.00' } : body });
  });
  await readyToBill(page, browser, baseURL!, `Old ${R}`, 'Old total');
  // The page has read the old total by now, if it reads one before the dialog is asked for.
  await page.waitForLoadState('networkidle');
  old = false;
  await page.getByRole('button', { name: 'Create invoice' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create invoice' });
  await expect(dialog.getByLabel('Amount')).toHaveValue('590.00');
  await expect(dialog.getByText(/590\.00, GST included/)).toBeVisible();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('a read of the estimate already on its way is not the one the dialog opens with', async ({ page, browser, baseURL }) => {
  await readyToBill(page, browser, baseURL!, `Early ${R}`, 'Early press', false);
  // A page that holds no estimate yet, whose first read is answered now, while the job is in Repair, and arrives late.
  await page.reload();
  let first = true;
  await page.route(ESTIMATE, async (route) => {
    if (route.request().method() !== 'GET' || !first) return route.continue();
    first = false;
    const response = await route.fetch();
    await new Promise((done) => setTimeout(done, 4_000));
    await route.fulfill({ response }).catch(() => undefined); // already cancelled by the page
  });
  const asked = page.waitForRequest(ESTIMATE);
  await page.getByRole('tab', { name: 'Estimate' }).click();
  await asked;
  await page.getByRole('button', { name: 'Repair done' }).click();
  await page.getByRole('button', { name: 'Create invoice' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create invoice' });
  await expect(dialog.getByLabel('Amount')).toHaveValue('590.00', { timeout: 10_000 });
  await expect(dialog.getByText(/590\.00, GST included/)).toBeVisible();
  // The tab whose read was cancelled has its lines all the same.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('tabpanel')).toContainText(`E2E controller ${R}`);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('a job under warranty is closed from the form with nothing to pay', async ({ page }) => {
  const customer = `Ravi ${R}`;
  const job = await newJob(page, customer, 'Does not charge', true);
  await openFromBoard(page, job, customer);
  await diagnose(page);
  // Under warranty every line costs nothing.
  await approve(page, null);
  await page.getByRole('button', { name: 'Repair done' }).click();
  await expect(page.getByText('Repair done: ready for pickup.').first()).toBeVisible();
  await page.getByRole('button', { name: 'Close under warranty' }).click();
  const dialog = page.getByRole('dialog', { name: 'Close under warranty' });
  await expect(dialog.getByText(/0\.00, GST included/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Close under warranty' }).click();
  await expect(page.getByText(/Job closed under warranty: invoice .* at nothing to pay/).first()).toBeVisible();
  await expect(page.getByRole('link', { name: /^Invoice / })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close under warranty' })).toBeHidden();
});

test('a bill the checks refuse says what to do, keeps what was typed, and paying in full goes through', async ({ page, browser, baseURL }) => {
  const customer = `Nikhil ${R}`;
  await readyToBill(page, browser, baseURL!, customer, 'Dead on arrival');
  await page.getByRole('button', { name: 'Create invoice' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create invoice' });
  // A customer with no credit limit can't take it all on credit: no hold is offered, the way on is named, and the date stays.
  await dialog.getByLabel('Payment now').selectOption('later');
  await dialog.getByRole('button', { name: 'Create invoice' }).click();
  await expect(dialog.getByRole('alert')).toContainText('ask someone who manages credit limits');
  await expect(dialog.getByRole('alert')).not.toContainText(/hold/i);
  await expect(page.getByText('ask someone who manages credit limits')).toHaveCount(1);
  await expect(dialog.getByLabel('Payment now')).toHaveValue('later');
  // A lost answer to Send for approval says RadCore couldn't be reached, as the other steps do.
  await page.route(/\/api\/jobs\/[0-9a-f-]+\/bill\/hold/, (route) => route.abort('aborted'));
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  await expect(dialog.getByRole('alert')).toContainText('RadCore could not be reached');
  await page.unroute(/\/api\/jobs\/[0-9a-f-]+\/bill\/hold/);
  // Paying in full now goes through.
  await dialog.getByLabel('Payment now').selectOption('cash');
  await dialog.getByLabel('Amount').fill('590.00');
  await dialog.getByRole('button', { name: 'Create invoice' }).click();
  await expect(page.getByText(/Invoice .* made and the job handed back/).first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  // Handed over at the counter, its invoice names no ship-to (W13).
  await page.getByRole('link', { name: /^Invoice / }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Invoice');
  await expect(page.getByText('Place of supply')).toBeVisible();
  await expect(page.getByText('Ship to')).toHaveCount(0);
});

test('once billed, a failed refresh brings back no button, and the invoice link stays', async ({ page, browser, baseURL, pageProblems }) => {
  await readyToBill(page, browser, baseURL!, `Omar ${R}`, 'Hums');
  await page.getByRole('button', { name: 'Create invoice' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create invoice' });
  // Every read of the job fails from here: the bill itself goes through, the page keeps reading Ready.
  await failReads(page);
  await dialog.getByRole('button', { name: 'Create invoice' }).click();
  await expect(page.getByRole('link', { name: /^Invoice / })).toBeVisible();
  await notOffered(page, 'Create invoice', 'Not ready: back to repair', 'Cancel job');
  noAbortNoise(pageProblems);
});

// A bill sent for approval (RAD-231): the job stays Ready and says where the approval stands.
const q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
const STEPS = ['Create invoice', 'Not ready: back to repair', 'Cancel job', 'Complete the bill'];
const jobId = (url: string) => url.split('/').pop()!;

/** Another person (the owner) decides the request for the job's held bill. */
async function decide(browser: Browser, baseURL: string, job: string, decision: 'approve' | 'reject') {
  const orderId = ((await (await api.get(`/api/jobs/${job}/work?input=${q({ id: job })}`)).json()) as { bill: { orderId: string } }).bill.orderId;
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL });
  try {
    const o = owner.request;
    const pending = (await (await o.get(`/api/approvals/sales-order-override?input=${q({ filter: {}, limit: 100 })}`)).json()) as { items: { id: string; recordId: string; about: { ref: string | null } | null }[] };
    const row = pending.items.find((p) => p.recordId === orderId)!;
    // A workshop bill's row names its job (W12).
    expect(row.about?.ref).toBeTruthy();
    const request = row.id;
    const { versionHash } = (await (await o.get(`/api/approvals/sales-order-override/${request}?input=${q({ id: request })}`)).json()) as { versionHash: string };
    const res = await o.post(`/api/approvals/sales-order-override/${request}/decision`, { headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL).origin },
      data: decision === 'approve' ? { id: request, decision, versionHash } : { id: request, decision, reason: 'E2E: too much owed' } });
    expect(res.status(), await res.text()).toBe(200);
  } finally {
    await owner.close();
  }
}

/** Create invoice for a customer with no credit, the bill left (partly) unpaid: refused, then sent for approval. */
async function sendForApproval(page: Page, pay: { method: 'later' } | { method: 'card'; amount: string; code: string }) {
  await page.getByRole('button', { name: 'Create invoice' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create invoice' });
  await dialog.getByLabel('Payment now').selectOption(pay.method);
  if (pay.method === 'card') {
    await dialog.getByLabel('Amount').fill(pay.amount);
    await dialog.getByLabel('Card approval code').fill(pay.code);
  }
  await dialog.getByRole('button', { name: 'Create invoice' }).click();
  await expect(dialog.getByRole('alert')).toContainText('send it for approval');
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
}

async function noSteps(page: Page, ...except: string[]) {
  await notOffered(page, ...STEPS.filter((n) => !except.includes(n)));
}

let cuts = 0;
const failReads = (page: Page) => page.route(/\/api\/jobs\/[0-9a-f-]+(\/|\?|$)/, (route) => {
  if (route.request().method() !== 'GET') return route.fallback();
  cuts += 1;
  return route.abort('aborted');
});
/** The reads were cut, and that made no problem of its own. */
const noAbortNoise = (pageProblems: string[]) => {
  expect(cuts).toBeGreaterThan(0);
  cuts = 0;
  expect(pageProblems.splice(0)).toEqual([]);
};

test('a bill sent for approval waits on the job, is approved by someone else, completed, and the job handed back', async ({ page, browser, baseURL }) => {
  test.slow();
  const job = await readyToBill(page, browser, baseURL!, `Pooja ${R}`, 'Sparks');
  await sendForApproval(page, { method: 'later' });
  await expect(page.getByText('This bill is waiting for approval.')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await noSteps(page);
  await expect(page.getByRole('button', { name: 'Drop this bill' })).toBeVisible();
  // 320 px and axe on the waiting state.
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expectAccessible(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  // The approver's link leads to the order, which says it is a job's bill and offers no way round the job.
  const orderId = ((await (await api.get(`/api/jobs/${jobId(job.url)}/work?input=${q({ id: jobId(job.url) })}`)).json()) as { bill: { orderId: string } }).bill.orderId;
  await page.goto(`/sales/orders/${orderId}`);
  await expect(page.getByText('This is the bill for a service job.')).toBeVisible();
  await notOffered(page, 'Edit', 'Delete', 'Confirm');
  await expectAccessible(page);
  await page.goto(job.url);
  await decide(browser, baseURL!, jobId(job.url), 'approve');
  // The page left open follows when the window comes back into focus: no reload.
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText('This bill is approved.')).toBeVisible();
  await noSteps(page, 'Complete the bill');
  await expectAccessible(page);
  // By keyboard: Complete the bill, then its dialog's button.
  await page.getByRole('button', { name: 'Complete the bill' }).focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Complete the bill' });
  await expect(dialog.getByLabel(/Card approval code/)).toHaveCount(0);
  await expect(dialog).toContainText('590.00');
  await dialog.getByRole('button', { name: 'Complete the bill' }).click();
  await expect(page.getByRole('link', { name: /^Invoice / })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await noSteps(page);
  await page.goto(job.url);
  await expect(page.getByRole('list', { name: 'Job stage' }).locator('[aria-current="step"]')).toContainText('Handed back');
});

test('a card payment planned with the bill asks its code again after a reload, and a failed refresh after completing keeps the job closed', async ({ page, browser, baseURL, pageProblems }) => {
  test.slow();
  const job = await readyToBill(page, browser, baseURL!, `Sunil ${R}`, 'Smokes');
  await sendForApproval(page, { method: 'card', amount: '100.00', code: 'AUTH-1' });
  await expect(page.getByText('This bill is waiting for approval.')).toBeVisible();
  await decide(browser, baseURL!, jobId(job.url), 'approve');
  await page.reload();
  await page.getByRole('button', { name: 'Complete the bill' }).click();
  const dialog = page.getByRole('dialog', { name: 'Complete the bill' });
  await expect(dialog.getByLabel(/Card approval code, card payment 1 of 1/)).toBeVisible();
  // The code is asked for: empty is refused, then typed.
  await dialog.getByRole('button', { name: 'Complete the bill' }).click();
  await expect(dialog.getByText('Enter the approval code from the card machine')).toBeVisible();
  await failReads(page);
  await dialog.getByLabel(/Card approval code, card payment 1 of 1/).fill('AUTH-2');
  await dialog.getByRole('button', { name: 'Complete the bill' }).click();
  await expect(page.getByRole('link', { name: /^Invoice / })).toBeVisible();
  await noSteps(page);
  await expect(page.getByRole('button', { name: 'Drop this bill' })).toHaveCount(0);
  noAbortNoise(pageProblems);
});

test('a bill turned down is dropped, even when the refresh fails, and the job is billed in full', async ({ page, browser, baseURL, pageProblems }) => {
  test.slow();
  const job = await readyToBill(page, browser, baseURL!, `Tara ${R}`, 'Dim');
  await sendForApproval(page, { method: 'later' });
  await expect(page.getByText('This bill is waiting for approval.')).toBeVisible();
  await decide(browser, baseURL!, jobId(job.url), 'reject');
  await page.reload();
  await expect(page.getByText('The approval was turned down.')).toBeVisible();
  await noSteps(page);
  await expect(page.getByRole('button', { name: 'Complete the bill' })).toHaveCount(0);
  await failReads(page);
  await page.getByRole('button', { name: 'Drop this bill' }).click();
  await page.getByRole('dialog', { name: 'Drop this bill' }).getByRole('button', { name: 'Drop the bill' }).click();
  await expect(page.getByText('The approval was turned down.')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Create invoice' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await page.unroute(/\/api\/jobs\/[0-9a-f-]+(\/|\?|$)/);
  await page.reload();
  await page.getByRole('button', { name: 'Create invoice' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create invoice' });
  await dialog.getByLabel('Amount').fill('590.00');
  await dialog.getByRole('button', { name: 'Create invoice' }).click();
  await expect(page.getByRole('link', { name: /^Invoice / })).toBeVisible();
  noAbortNoise(pageProblems);
});

test('a bill held by someone else only says it is waiting, and a failed refresh after sending still shows it waiting', async ({ page, browser, baseURL, pageProblems }) => {
  test.slow();
  const job = await readyToBill(page, browser, baseURL!, `Uma ${R}`, 'Rattles');
  await failReads(page);
  await sendForApproval(page, { method: 'later' });
  await expect(page.getByText('This bill is waiting for approval.')).toBeVisible();
  await noSteps(page);
  await page.unroute(/\/api\/jobs\/[0-9a-f-]+(\/|\?|$)/);
  // The reader may not act on it: the read answers no order.
  await page.route(/\/api\/jobs\/[0-9a-f-]+\/work/, async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { bill: { orderId: string | null } | null };
    if (body.bill !== null) body.bill.orderId = null;
    await route.fulfill({ response: res, json: body });
  });
  await page.goto(job.url);
  await expect(page.getByText('Someone else sent this bill for approval, and only they can complete or drop it.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Drop this bill' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Complete the bill' })).toHaveCount(0);
  await noSteps(page);
  noAbortNoise(pageProblems);
});

test('a bill dropped from another tab replaces what this page remembers, once a good read comes', async ({ page, browser, baseURL }) => {
  test.slow();
  const job = await readyToBill(page, browser, baseURL!, `Vikram ${R}`, 'Clicks');
  await sendForApproval(page, { method: 'later' });
  await expect(page.getByText('This bill is waiting for approval.')).toBeVisible();
  await send('post', `/jobs/${jobId(job.url)}/bill/drop`, { id: jobId(job.url) });
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText('This bill is waiting for approval.')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Create invoice' })).toBeVisible();
});
